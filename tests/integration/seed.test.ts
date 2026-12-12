import { mkdir, mkdtemp, readdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { and, eq, isNotNull } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { db } from '@/src/db/client';
import {
  baileysAuth,
  account,
  contacts,
  conversations,
  geocodeCache,
  messages,
  plateMatches,
  publications,
  pushSubscriptions,
  rateLimit,
  reportMedia,
  reports,
  session,
  settings,
  user,
} from '@/src/db/schema';
import { resetDemo } from '@/src/demo/reset';
import { seedDemo } from '@/src/demo/seed';
import { CATEGORIES, asksContactConsent, type Category } from '@/src/domain/categories';
import { isInMdp } from '@/src/domain/geo';
import { QUEUES, enqueueJob, stopBoss } from '@/src/jobs/boss';
import { LocalDiskStorage } from '@/src/media/storage';
import { getMediaStorage, setMediaStorage } from '@/src/media/storage-instance';

let dir: string;

beforeAll(async () => {
  dir = await mkdtemp(path.join(tmpdir(), 'alertas-seed-'));
  setMediaStorage(new LocalDiskStorage(dir));
});
// La base se trunca entre tests (setup.ts); el directorio de medias también se vacía.
beforeEach(async () => {
  await rm(dir, { recursive: true, force: true });
  await mkdir(dir, { recursive: true });
});
afterAll(async () => {
  await stopBoss();
  setMediaStorage(null);
  await rm(dir, { recursive: true, force: true });
});

const files = async () => (await readdir(dir)).filter((f) => !f.endsWith('.json'));

describe('seedDemo', () => {
  it('crea 30 reportes dentro de Mar del Plata y todas las categorías', async () => {
    const res = await seedDemo();
    expect(res.reports).toBe(30);
    const rows = await db.select().from(reports);
    expect(rows).toHaveLength(30);
    for (const r of rows) expect(isInMdp({ lat: r.lat!, lng: r.lng! })).toBe(true);
    expect(new Set(rows.map((r) => r.category))).toEqual(new Set(CATEGORIES));
    expect(rows.every((r) => ['visible', 'approved', 'resolved'].includes(r.status))).toBe(true);
    expect(rows.filter((r) => r.status === 'approved').length).toBeGreaterThanOrEqual(5);
    expect(rows.filter((r) => r.status === 'resolved').length).toBeGreaterThanOrEqual(2);
    // Algunos de las últimas 24 h y ninguno en el futuro.
    const now = Date.now();
    expect(rows.some((r) => now - r.occurredAt!.getTime() < 24 * 3600_000)).toBe(true);
    expect(rows.every((r) => r.createdAt.getTime() <= now)).toBe(true);
  });

  it('incluye el robo de moto AB123CD y otros robos de vehículo con patente', async () => {
    await seedDemo();
    const [moto] = await db
      .select()
      .from(reports)
      .where(and(eq(reports.category, 'robo'), eq(reports.plateNormalized, 'AB123CD')));
    expect(moto?.subtype).toBe('moto');
    expect(moto?.status).toBe('visible');
    const withPlate = await db
      .select()
      .from(reports)
      .where(and(eq(reports.category, 'robo'), isNotNull(reports.plateNormalized)));
    expect(withPlate.length).toBeGreaterThanOrEqual(4);
    expect(withPlate.every((r) => r.subtype === 'moto' || r.subtype === 'auto')).toBe(true);
  });

  it('contactos inventados: sin nombre y con teléfono solo si hay consentimiento', async () => {
    await seedDemo();
    const rows = await db.select({ c: contacts, r: reports }).from(reports).innerJoin(contacts, eq(reports.contactId, contacts.id));
    expect(rows).toHaveLength(30);
    for (const { c, r } of rows) {
      expect(c.displayName).toBeNull();
      expect(c.externalId).toMatch(/^seed-\d\d$/);
      const hasPhone = c.phone !== null;
      expect(hasPhone).toBe(r.contactPublicConsent && asksContactConsent(r.category as Category));
      if (hasPhone) expect(c.phone).toMatch(/^54922300000\d\d$/);
    }
    expect(rows.some(({ c }) => c.phone)).toBe(true);
  });

  it('los approved con imagen tienen derivado y mediaApproved', async () => {
    const res = await seedDemo();
    expect(res.images).toBeGreaterThanOrEqual(3);
    const media = await db.select({ m: reportMedia, r: reports }).from(reportMedia).innerJoin(reports, eq(reportMedia.reportId, reports.id));
    expect(media).toHaveLength(res.images);
    for (const { m, r } of media) {
      expect(r.status).toBe('approved');
      expect(r.mediaApproved).toBe(true);
      expect(m.derivedKey).toBeTruthy();
      expect(m.excluded).toBe(false);
    }
    expect(await files()).toHaveLength(res.images * 2);
  });

  it('con withoutAb123cd siembra 29 reportes, sin el robo de AB123CD, y el resto igual', async () => {
    const res = await seedDemo({ withoutAb123cd: true });
    expect(res.reports).toBe(29);
    const rows = await db.select().from(reports);
    expect(rows).toHaveLength(29);
    expect(rows.some((r) => r.plateNormalized === 'AB123CD')).toBe(false);
    expect(new Set(rows.map((r) => r.category))).toEqual(new Set(CATEGORIES));
  });

  it('sembrar dos veces no duplica: reemplaza lo sembrado antes', async () => {
    await seedDemo();
    await seedDemo();
    expect(await db.select().from(reports)).toHaveLength(30);
    expect(await db.select().from(contacts)).toHaveLength(30);
    expect(await files()).toHaveLength((await db.select().from(reportMedia)).length * 2);
  });
});

describe('resetDemo', () => {
  it('borra todo lo de los vecinos, resiembra 30 y conserva admins, ajustes y baileys_auth', async () => {
    await db.insert(user).values({ id: 'u1', name: 'admin', email: 'admin@example.com' });
    await db.insert(settings).values({ key: 'watermark', value: { position: 'center' } });
    await db.insert(baileysAuth).values({ key: 'creds', value: { a: 1 } });
    const exp = new Date(Date.now() + 3600_000);
    await db.insert(session).values({ id: 's1', userId: 'u1', token: 't1', expiresAt: exp });
    await db.insert(account).values({ id: 'a1', userId: 'u1', accountId: 'u1', providerId: 'credential' });
    await db.insert(pushSubscriptions).values({ userId: 'u1', endpoint: 'https://push.example/1', keys: { p256dh: 'p', auth: 'a' } });
    await db.insert(geocodeCache).values({ query: 'q', result: {} });
    await db.insert(rateLimit).values({ id: 'r1', key: 'k', count: 1, lastRequest: 1 });

    await seedDemo();
    await enqueueJob(QUEUES.sendPush, { reportId: 'demo' });
    const [c] = await db.insert(contacts).values({ channel: 'whatsapp', externalId: 'real-1', phone: '5492230000000' }).returning();
    const [conv] = await db.insert(conversations).values({ contactId: c!.id, channel: 'whatsapp' }).returning();
    await getMediaStorage().put('mensaje-suelto.ogg', new Uint8Array([1]), 'audio/ogg');
    await db.insert(messages).values({ conversationId: conv!.id, direction: 'in', kind: 'audio', mediaKey: 'mensaje-suelto.ogg' });
    const [theft] = await db.select().from(reports).where(eq(reports.plateNormalized, 'AB123CD'));
    const [other] = await db.insert(reports).values({ contactId: c!.id, category: 'avistamiento' }).returning();
    await db.insert(plateMatches).values({ theftReportId: theft!.id, sightingReportId: other!.id, kind: 'exact' });
    await db.insert(publications).values({ reportId: theft!.id, target: 'channel', format: 'text' });

    const res = await resetDemo();
    expect(res.deleted.reports).toBe(31);
    expect(res.deleted.conversations).toBe(1);
    expect(res.deleted.messages).toBe(1);
    expect(res.deleted.matches).toBe(1);
    expect(res.deleted.publications).toBe(1);
    expect(res.seeded.reports).toBe(30);
    expect(res.deleted.jobs).toBeGreaterThanOrEqual(1);

    expect(await db.select().from(reports)).toHaveLength(30);
    expect(await db.select().from(conversations)).toHaveLength(0);
    expect(await db.select().from(messages)).toHaveLength(0);
    expect(await db.select().from(plateMatches)).toHaveLength(0);
    expect(await db.select().from(publications)).toHaveLength(0);
    expect((await db.select().from(contacts)).every((x) => x.externalId.startsWith('seed-'))).toBe(true);
    expect(await db.select().from(user)).toHaveLength(1);
    expect(await db.select().from(settings)).toHaveLength(1);
    expect(await db.select().from(baileysAuth)).toHaveLength(1);
    for (const t of [session, account, pushSubscriptions, geocodeCache, rateLimit]) {
      expect(await db.select().from(t)).toHaveLength(1);
    }
    // Solo quedan los archivos de las imágenes recién sembradas.
    expect(await files()).toHaveLength(res.seeded.images * 2);
  });

  it('con la base vacía no falla', async () => {
    const res = await resetDemo();
    expect(res.deleted.reports).toBe(0);
    expect(res.seeded.reports).toBe(30);
  });
});
