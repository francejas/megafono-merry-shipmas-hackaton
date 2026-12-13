import { describe, expect, it } from 'vitest';
import { GET } from '@/app/api/public/reports/route';
import { db } from '@/src/db/client';
import { reportMedia, type reports } from '@/src/db/schema';
import { getPublicReport, listMapPins } from '@/src/reports/public';
import { insertContact, insertReport } from './helpers';

const PHONE = '+5492230000091';

async function seed(o: Partial<typeof reports.$inferInsert> = {}) {
  const contact = await insertContact({ externalId: `ext-${Math.random()}`, phone: PHONE, displayName: 'Marta Secreta' });
  return insertReport({
    contactId: contact.id,
    subtype: null,
    lat: -38.0,
    lng: -57.55,
    summary: 'Resumen público',
    originalText: 'Texto original del vecino',
    originalConsent: 'without_name',
    // Un approved pasó por "Aprobar": tiene approvedAt salvo que el test diga otra cosa.
    approvedAt: o.status === 'approved' ? new Date() : null,
    ...o,
  });
}

async function addMedia(reportId: string, derivedKey: string | null, excluded = false, createdAt?: Date) {
  await db.insert(reportMedia).values({
    reportId,
    kind: 'image',
    originalKey: `orig-${derivedKey}-${Math.random()}`,
    derivedKey,
    excluded,
    ...(createdAt ? { createdAt } : {}),
  });
}

const list = async (qs = '') => {
  const res = await GET(new Request(`http://localhost/api/public/reports${qs}`));
  return { res, body: (await res.json()) as { reports?: Record<string, unknown>[]; error?: string } };
};

describe('GET /api/public/reports', () => {
  it('nunca incluye phone, externalId ni displayName', async () => {
    await seed({ status: 'approved', category: 'mascota', contactPublicConsent: true });
    const { res, body } = await list();
    expect(res.headers.get('cache-control')).toBe('no-store');
    const json = JSON.stringify(body);
    const keys = new Set<string>();
    const walk = (v: unknown) => {
      if (Array.isArray(v)) v.forEach(walk);
      else if (v && typeof v === 'object') {
        for (const [k, x] of Object.entries(v)) {
          keys.add(k);
          walk(x);
        }
      }
    };
    walk(body);
    for (const k of ['phone', 'externalId', 'external_id', 'displayName', 'display_name', 'contactId']) {
      expect(keys.has(k)).toBe(false);
    }
    expect(json).not.toContain('Marta Secreta');
    expect(json).not.toContain('ext-');
  });

  it('no lista held, hidden ni merged', async () => {
    for (const s of ['held', 'hidden', 'merged'] as const) await seed({ status: s });
    const ok = await seed({ status: 'visible' });
    const { body } = await list();
    expect(body.reports!.map((r) => r.id)).toEqual([ok.id]);
  });

  it('no lista reportes sin coordenadas', async () => {
    await seed({ lat: null, lng: null });
    expect((await list()).body.reports).toEqual([]);
  });

  it('un visible no trae originalText ni mediaUrls', async () => {
    const r = await seed({ status: 'visible', mediaApproved: true });
    await addMedia(r.id, 'k1.jpg');
    const [item] = (await list()).body.reports!;
    expect(item).not.toHaveProperty('originalText');
    expect(item!.mediaUrls).toEqual([]);
    expect(item!.resolved).toBe(false);
  });

  it('approved con consentimiento trae originalText; con "no" o null no', async () => {
    const yes = await seed({ status: 'approved' });
    const no = await seed({ status: 'approved', originalConsent: 'no' });
    const nul = await seed({ status: 'resolved', originalConsent: null });
    const by = new Map((await list()).body.reports!.map((r) => [r.id, r]));
    expect(by.get(yes.id)!.originalText).toBe('Texto original del vecino');
    expect(by.get(no.id)).not.toHaveProperty('originalText');
    expect(by.get(nul.id)).not.toHaveProperty('originalText');
    expect(by.get(nul.id)!.resolved).toBe(true);
  });

  it('el original solo sale si un admin aprobó: un resolved nunca aprobado no lo trae (R26)', async () => {
    const neverApproved = await seed({ status: 'resolved', originalConsent: 'without_name', approvedAt: null });
    const approvedThenResolved = await seed({ status: 'resolved', originalConsent: 'without_name', approvedAt: new Date() });
    const by = new Map((await list()).body.reports!.map((r) => [r.id, r]));
    expect(by.get(neverApproved.id)).not.toHaveProperty('originalText');
    expect(by.get(approvedThenResolved.id)!.originalText).toBe('Texto original del vecino');
    expect((await getPublicReport(neverApproved.id))!.originalText).toBeUndefined();
  });

  it('mediaUrls respeta mediaApproved, exclusión y orden', async () => {
    const t = (n: number) => new Date(Date.UTC(2026, 0, 1, 0, 0, n));
    const ok = await seed({ status: 'approved', mediaApproved: true });
    await addMedia(ok.id, 'b.jpg', false, t(2));
    await addMedia(ok.id, 'a.jpg', false, t(1));
    await addMedia(ok.id, 'x.jpg', true, t(3));
    await addMedia(ok.id, null, false, t(4));
    const notApproved = await seed({ status: 'approved', mediaApproved: false });
    await addMedia(notApproved.id, 'c.jpg');
    const by = new Map((await list()).body.reports!.map((r) => [r.id, r]));
    expect(by.get(ok.id)!.mediaUrls).toEqual(['/media/a.jpg', '/media/b.jpg']);
    expect(by.get(notApproved.id)!.mediaUrls).toEqual([]);
  });

  it('una mascota con consentimiento trae contactPhone; un robo nunca', async () => {
    const pet = await seed({ category: 'mascota', contactPublicConsent: true });
    const robo = await seed({ category: 'robo', contactPublicConsent: true });
    const noConsent = await seed({ category: 'mascota', contactPublicConsent: false });
    const by = new Map((await list()).body.reports!.map((r) => [r.id, r]));
    expect(by.get(pet.id)!.contactPhone).toBe(PHONE);
    expect(by.get(robo.id)).not.toHaveProperty('contactPhone');
    expect(by.get(noConsent.id)).not.toHaveProperty('contactPhone');
  });

  it('filtra por categoría y since; valida parámetros', async () => {
    const old = await seed({ category: 'pozo', createdAt: new Date('2020-01-01T00:00:00Z') });
    const fresh = await seed({ category: 'pozo' });
    await seed({ category: 'basura' });
    expect((await list('?category=pozo')).body.reports!.map((r) => r.id).sort()).toEqual([old.id, fresh.id].sort());
    expect((await list('?category=pozo&since=2024-01-01')).body.reports!.map((r) => r.id)).toEqual([fresh.id]);
    const bad = await list('?category=nope');
    expect(bad.res.status).toBe(400);
    expect(bad.body).toEqual({ error: 'invalid_category' });
    const badSince = await list('?since=ayer');
    expect(badSince.res.status).toBe(400);
    expect(badSince.body).toEqual({ error: 'invalid_since' });
  });
});

describe('listMapPins', () => {
  it('trae los mismos reportes que la API, en el mismo orden y solo con los campos del mapa', async () => {
    for (const status of ['held', 'hidden', 'merged'] as const) await seed({ status });
    await seed({ lat: null, lng: null });
    const at = (day: number) => new Date(Date.UTC(2026, 0, day));
    const old = await seed({ status: 'resolved', subtype: 'moto', createdAt: at(1) });
    const recent = await seed({ status: 'approved', category: 'mascota', contactPublicConsent: true, createdAt: at(2) });
    const pin = { lat: -38.0, lng: -57.55, summary: 'Resumen público' };
    const pins = await listMapPins();
    expect(pins).toStrictEqual([
      { ...pin, id: recent.id, category: 'mascota', subtype: undefined, resolved: false, createdAt: at(2).toISOString() },
      { ...pin, id: old.id, category: 'robo', subtype: 'moto', resolved: true, createdAt: at(1).toISOString() },
    ]);
    expect((await list()).body.reports!.map((r) => r.id)).toEqual(pins.map((p) => p.id));
  });
});

describe('media en la API pública', () => {
  it('la SQL descarta excluidas, sin derivar y de reportes con mediaApproved=false aunque estén approved', async () => {
    const r = await seed({ status: 'approved', mediaApproved: false });
    await addMedia(r.id, 'z.jpg');
    const detail = await getPublicReport(r.id);
    expect(detail!.mediaUrls).toEqual([]);
    const ok = await seed({ status: 'resolved', mediaApproved: true });
    await addMedia(ok.id, 'ok.jpg');
    await addMedia(ok.id, 'ex.jpg', true);
    await addMedia(ok.id, null);
    expect((await getPublicReport(ok.id))!.mediaUrls).toEqual(['/media/ok.jpg']);
  });
});

describe('getPublicReport', () => {
  it('devuelve visible aunque no tenga coordenadas; null para held, merged o inexistente', async () => {
    const noCoords = await seed({ lat: null, lng: null });
    expect((await getPublicReport(noCoords.id))!.lat).toBeNull();
    const held = await seed({ status: 'held' });
    const merged = await seed({ status: 'merged' });
    expect(await getPublicReport(held.id)).toBeNull();
    expect(await getPublicReport(merged.id)).toBeNull();
    expect(typeof (await getPublicReport(noCoords.id))!.createdAt).toBe('string');
    expect(await getPublicReport('00000000-0000-4000-8000-000000000000')).toBeNull();
  });
});
