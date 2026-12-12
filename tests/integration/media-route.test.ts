import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { eq } from 'drizzle-orm';
import sharp from 'sharp';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { GET } from '@/app/media/[key]/route';
import { db } from '@/src/db/client';
import { contacts, reportMedia, reports, settings, type ReportStatus } from '@/src/db/schema';
import { deriveReportMedia } from '@/src/jobs/handlers/derive-media';
import { LocalDiskStorage, newMediaKey } from '@/src/media/storage';
import { setMediaStorage } from '@/src/media/storage-instance';

let dir: string;
let storage: LocalDiskStorage;

beforeAll(async () => {
  dir = await mkdtemp(path.join(tmpdir(), 'alertas-media-'));
  storage = new LocalDiskStorage(dir);
  setMediaStorage(storage);
});
afterAll(async () => {
  setMediaStorage(null);
  await rm(dir, { recursive: true, force: true });
});

const jpeg = () =>
  sharp({ create: { width: 400, height: 300, channels: 3, background: '#336699' } })
    .jpeg()
    .toBuffer()
    .then((b) => new Uint8Array(b));

const call = (key: string) =>
  GET(new Request(`http://localhost/media/${key}`), { params: Promise.resolve({ key }) } as never);

async function seedReport(status: ReportStatus = 'visible', mediaApproved = false) {
  const [c] = await db.insert(contacts).values({ channel: 'whatsapp', externalId: 'x', phone: 'x' }).returning();
  const [r] = await db
    .insert(reports)
    .values({ contactId: c!.id, category: 'robo', status, mediaApproved })
    .returning();
  return r!;
}

async function seedWithDerived(o: { status: ReportStatus; mediaApproved: boolean; excluded?: boolean }) {
  const report = await seedReport(o.status, o.mediaApproved);
  const originalKey = newMediaKey('image/jpeg');
  const derivedKey = newMediaKey('image/jpeg');
  await storage.put(originalKey, await jpeg(), 'image/jpeg');
  await storage.put(derivedKey, await jpeg(), 'image/jpeg');
  await db
    .insert(reportMedia)
    .values({ reportId: report.id, kind: 'image', originalKey, derivedKey, excluded: o.excluded ?? false });
  return { originalKey, derivedKey };
}

describe('GET /media/:key', () => {
  it('aprobado: 200 con content-type y cabeceras de seguridad', async () => {
    const { derivedKey } = await seedWithDerived({ status: 'approved', mediaApproved: true });
    const res = await call(derivedKey);
    expect(res.status).toBe(200);
    expect(res.headers.get('content-type')).toBe('image/jpeg');
    expect(res.headers.get('x-content-type-options')).toBe('nosniff');
    expect(res.headers.get('cache-control')).toBe('public, max-age=60');
    expect((await res.arrayBuffer()).byteLength).toBeGreaterThan(0);
  });

  it('resolved con mediaApproved también se sirve', async () => {
    const { derivedKey } = await seedWithDerived({ status: 'resolved', mediaApproved: true });
    expect((await call(derivedKey)).status).toBe(200);
  });

  it('no aprobado (visible): 404', async () => {
    const { derivedKey } = await seedWithDerived({ status: 'visible', mediaApproved: false });
    expect((await call(derivedKey)).status).toBe(404);
  });

  it('resolved pero mediaApproved=false: 404', async () => {
    const { derivedKey } = await seedWithDerived({ status: 'resolved', mediaApproved: false });
    expect((await call(derivedKey)).status).toBe(404);
  });

  it('mediaApproved pero estado hidden: 404', async () => {
    const { derivedKey } = await seedWithDerived({ status: 'hidden', mediaApproved: true });
    expect((await call(derivedKey)).status).toBe(404);
  });

  it('archivo excluido: 404', async () => {
    const { derivedKey } = await seedWithDerived({ status: 'approved', mediaApproved: true, excluded: true });
    expect((await call(derivedKey)).status).toBe(404);
  });

  it('un originalKey nunca se sirve, aunque el reporte esté aprobado', async () => {
    const { originalKey } = await seedWithDerived({ status: 'approved', mediaApproved: true });
    expect((await call(originalKey)).status).toBe(404);
  });

  it('clave malformada o inexistente: 404', async () => {
    expect((await call('../x')).status).toBe(404);
    expect((await call('..%2Fx.jpg')).status).toBe(404);
    expect((await call(newMediaKey('image/jpeg'))).status).toBe(404);
  });
});

describe('derive-media', () => {
  const derivedOf = async (id: string) =>
    (await db.select().from(reportMedia).where(eq(reportMedia.id, id)))[0]!.derivedKey;

  async function addMedia(
    reportId: string,
    o: { kind?: 'image' | 'video'; excluded?: boolean; missing?: boolean } = {},
  ) {
    const originalKey = newMediaKey('image/jpeg');
    if (!o.missing) await storage.put(originalKey, await jpeg(), 'image/jpeg');
    const [m] = await db
      .insert(reportMedia)
      .values({ reportId, kind: o.kind ?? 'image', originalKey, excluded: o.excluded ?? false })
      .returning();
    return m!;
  }

  it('deriva imágenes con marca de agua, es idempotente y saltea video, excluidos y faltantes', async () => {
    const report = await seedReport();
    const image = await addMedia(report.id);
    const video = await addMedia(report.id, { kind: 'video' });
    const excluded = await addMedia(report.id, { excluded: true });
    const missing = await addMedia(report.id, { missing: true });

    await deriveReportMedia(report.id);
    const key = await derivedOf(image.id);
    expect(key).toMatch(/^[0-9a-f-]{36}\.jpg$/);
    const out = await storage.get(key!);
    const orig = await storage.get(image.originalKey);
    expect(out!.mime).toBe('image/jpeg');
    expect(Buffer.from(out!.bytes).equals(Buffer.from(orig!.bytes))).toBe(false);
    expect(await derivedOf(video.id)).toBeNull();
    expect(await derivedOf(excluded.id)).toBeNull();
    expect(await derivedOf(missing.id)).toBeNull();

    await deriveReportMedia(report.id);
    expect(await derivedOf(image.id)).toBe(key);
  });

  it('un archivo corrupto no bloquea a los demás: deriva el válido y el handler falla para reintentar', async () => {
    const report = await seedReport();
    const badKey = newMediaKey('image/jpeg');
    await storage.put(badKey, new Uint8Array([1, 2, 3, 4]), 'image/jpeg');
    const [bad] = await db
      .insert(reportMedia)
      .values({ reportId: report.id, kind: 'image', originalKey: badKey })
      .returning();
    const good = await addMedia(report.id);
    const spy = vi.spyOn(console, 'error').mockImplementation(() => {});

    await expect(deriveReportMedia(report.id)).rejects.toThrow(/fallaron/);
    spy.mockRestore();
    expect(await derivedOf(good.id)).toMatch(/\.jpg$/);
    expect(await derivedOf(bad!.id)).toBeNull();
  });

  it('usa la configuración guardada en settings', async () => {
    await db.insert(settings).values({ key: 'watermark', value: { position: 'top-left', widthPct: 30, opacity: 1 } });
    const report = await seedReport();
    const image = await addMedia(report.id);
    await deriveReportMedia(report.id);
    const out = await storage.get((await derivedOf(image.id))!);
    const left = await sharp(out!.bytes).extract({ left: 0, top: 0, width: 200, height: 60 }).raw().toBuffer();
    const orig = await sharp((await storage.get(image.originalKey))!.bytes)
      .extract({ left: 0, top: 0, width: 200, height: 60 })
      .raw()
      .toBuffer();
    expect(left.equals(orig)).toBe(false);
  });
});
