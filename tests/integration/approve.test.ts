import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { eq } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { GET as getAdminMedia } from '@/app/api/admin/media/[key]/route';
import { POST as approveRoute } from '@/app/api/admin/reports/[id]/approve/route';
import { POST as retryRoute } from '@/app/api/admin/reports/[id]/channel/retry/route';
import { PATCH as patchRoute } from '@/app/api/admin/reports/[id]/route';
import { auth } from '@/src/auth/auth';
import { createAdmin } from '@/src/auth/create-admin';
import { db } from '@/src/db/client';
import { GET as eventsRoute } from '@/app/api/admin/events/route';
import { EventEmitter } from 'node:events';
import { busListenerCount, closeEventListener, configureListenerForTests, subscribeEvents, subscriberCount, type AdminEvent } from '@/src/events/listen';
import { contacts, publications, reportMedia, reports, type ReportStatus } from '@/src/db/schema';
import { LocalDiskStorage, newMediaKey } from '@/src/media/storage';
import { setMediaStorage } from '@/src/media/storage-instance';

vi.mock('@/src/jobs/boss', async (orig) => ({
  ...(await orig<typeof import('@/src/jobs/boss')>()),
  enqueueJob: vi.fn(async () => {}),
}));
import { QUEUES, enqueueJob } from '@/src/jobs/boss';
import { approveReport, canRetryChannel, CHANNEL_UNCONFIRMED_ERROR, ReportNotApprovableError } from '@/src/reports/approve';

const BASE = 'http://localhost:3000';
const EMAIL = 'ivan@example.com';
const PASSWORD = 'una-clave-larga-123';

let dir: string;
beforeAll(async () => {
  dir = await mkdtemp(path.join(tmpdir(), 'alertas-approve-'));
  setMediaStorage(new LocalDiskStorage(dir));
});
afterAll(async () => {
  setMediaStorage(null);
  await closeEventListener();
  await rm(dir, { recursive: true, force: true });
});
beforeEach(() => vi.mocked(enqueueJob).mockClear());

async function adminCookie() {
  await createAdmin(EMAIL, PASSWORD);
  const res = await auth.handler(
    new Request(`${BASE}/api/auth/sign-in/email`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', origin: BASE, 'x-forwarded-for': '10.1.1.1' },
      body: JSON.stringify({ email: EMAIL, password: PASSWORD }),
    }),
  );
  return res.headers
    .getSetCookie()
    .map((c) => c.split(';')[0])
    .join('; ');
}

async function seedReport(o: Partial<typeof reports.$inferInsert> = {}) {
  const [c] = await db
    .insert(contacts)
    .values({ channel: 'whatsapp', externalId: `x${Math.random()}`, phone: '5492230000092' })
    .returning();
  const [r] = await db
    .insert(reports)
    .values({ contactId: c!.id, category: 'robo', subtype: 'moto', summary: 'Robo de moto', ...o })
    .returning();
  return r!;
}

const ctx = (id: string) => ({ params: Promise.resolve({ id }) });
const post = (path: string, cookie?: string, origin: string | null = BASE) =>
  new Request(`${BASE}${path}`, {
    method: 'POST',
    headers: { ...(origin ? { origin } : {}), ...(cookie ? { cookie } : {}) },
  });
const patch = (id: string, body: unknown, cookie?: string) =>
  new Request(`${BASE}/api/admin/reports/${id}`, {
    method: 'PATCH',
    headers: { 'content-type': 'application/json', origin: BASE, ...(cookie ? { cookie } : {}) },
    body: JSON.stringify(body),
  });
const statusOf = async (id: string) => (await db.select().from(reports).where(eq(reports.id, id)))[0]!;
const pubsOf = (id: string) => db.select().from(publications).where(eq(publications.reportId, id));

describe('approveReport', () => {
  it('un held pasa a approved, con mediaApproved y quién aprobó', async () => {
    const r = await seedReport({ status: 'held', sensitive: true });
    const out = await approveReport(r.id, 'admin-1');
    expect(out.status).toBe('approved');
    const row = await statusOf(r.id);
    expect(row).toMatchObject({ status: 'approved', mediaApproved: true, approvedBy: 'admin-1' });
    expect(row.approvedAt).toBeInstanceOf(Date);
    expect(enqueueJob).toHaveBeenCalledWith(QUEUES.deriveMedia, { reportId: r.id });
  });

  it('un robo de moto crea la publicación del Canal en queued y la encola', async () => {
    const r = await seedReport();
    const out = await approveReport(r.id, 'admin-1');
    const pubs = await pubsOf(r.id);
    expect(pubs).toHaveLength(1);
    expect(pubs[0]).toMatchObject({ target: 'channel', format: 'text', status: 'queued', publishedBy: 'admin-1' });
    expect(out.channelPublicationId).toBe(pubs[0]!.id);
    expect(enqueueJob).toHaveBeenCalledWith(QUEUES.publishChannel, { publicationId: pubs[0]!.id });
  });

  it('un pozo no crea publicación ni encola publish-channel', async () => {
    const r = await seedReport({ category: 'pozo', subtype: null });
    const out = await approveReport(r.id, 'admin-1');
    expect(await pubsOf(r.id)).toHaveLength(0);
    expect(out.channelPublicationId).toBeUndefined();
    expect(vi.mocked(enqueueJob).mock.calls.map((c) => c[0])).toEqual([QUEUES.deriveMedia]);
  });

  it('es idempotente: aprobar dos veces crea una sola publicación y conserva approvedAt', async () => {
    const r = await seedReport();
    await approveReport(r.id, 'admin-1');
    const first = (await statusOf(r.id)).approvedAt;
    const again = await approveReport(r.id, 'admin-2');
    expect(again.channelPublicationId).toBeUndefined();
    expect(await pubsOf(r.id)).toHaveLength(1);
    const row = await statusOf(r.id);
    expect(row.approvedAt).toEqual(first);
    expect(row.approvedBy).toBe('admin-1');
  });

  it('si la publicación anterior falló no crea otra', async () => {
    const r = await seedReport();
    await approveReport(r.id, 'admin-1');
    await db.update(publications).set({ status: 'failed', error: 'boom' }).where(eq(publications.reportId, r.id));
    await approveReport(r.id, 'admin-1');
    expect(await pubsOf(r.id)).toHaveLength(1);
  });

  it('hidden y merged no se pueden aprobar', async () => {
    for (const status of ['hidden', 'merged'] as ReportStatus[]) {
      const r = await seedReport({ status });
      await expect(approveReport(r.id, 'a')).rejects.toBeInstanceOf(ReportNotApprovableError);
      expect((await statusOf(r.id)).status).toBe(status);
    }
  });

  it('resolved queda resolved pero con mediaApproved', async () => {
    const r = await seedReport({ status: 'resolved' });
    const out = await approveReport(r.id, 'a');
    expect(out.status).toBe('resolved');
    expect(await statusOf(r.id)).toMatchObject({ status: 'resolved', mediaApproved: true });
  });

  it('aprobar un robo resuelto no crea publicación del Canal ni encola publish-channel', async () => {
    const r = await seedReport({ status: 'resolved' });
    const out = await approveReport(r.id, 'a');
    expect(out.channelPublicationId).toBeUndefined();
    expect(await pubsOf(r.id)).toHaveLength(0);
    expect(vi.mocked(enqueueJob).mock.calls.map((c) => c[0])).toEqual([QUEUES.deriveMedia]);
  });

  it('un held que el vecino dio por resuelto pasa a resolved y no sale al Canal (R25)', async () => {
    const r = await seedReport({ status: 'held', resolvedAt: new Date() });
    const out = await approveReport(r.id, 'a');
    expect(out).toEqual({ status: 'resolved' });
    expect(await statusOf(r.id)).toMatchObject({ status: 'resolved', mediaApproved: true });
    expect(await pubsOf(r.id)).toHaveLength(0);
    expect(vi.mocked(enqueueJob).mock.calls.map((c) => c[0])).toEqual([QUEUES.deriveMedia]);
  });

  it('si falla el encolado, la aprobación igual se guarda', async () => {
    vi.mocked(enqueueJob).mockRejectedValue(new Error('pgboss caído'));
    const spy = vi.spyOn(console, 'error').mockImplementation(() => {});
    const r = await seedReport();
    await expect(approveReport(r.id, 'a')).resolves.toMatchObject({ status: 'approved' });
    spy.mockRestore();
    vi.mocked(enqueueJob).mockResolvedValue(undefined);
    expect((await statusOf(r.id)).status).toBe('approved');
  });
});

describe('POST /api/admin/reports/:id/approve', () => {
  it('sin sesión da 401 y no aprueba', async () => {
    const r = await seedReport();
    const res = await approveRoute(post(`/x`), ctx(r.id));
    expect(res.status).toBe(401);
    expect((await statusOf(r.id)).status).toBe('visible');
  });

  it('con Origin ajeno da 403', async () => {
    const cookie = await adminCookie();
    const r = await seedReport();
    const res = await approveRoute(post(`/x`, cookie, 'https://evil.example.com'), ctx(r.id));
    expect(res.status).toBe(403);
    expect((await statusOf(r.id)).status).toBe('visible');
  });

  it('con sesión da 200 con el estado y la publicación', async () => {
    const cookie = await adminCookie();
    const r = await seedReport();
    const res = await approveRoute(post(`/x`, cookie), ctx(r.id));
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ status: 'approved', channelPublicationId: expect.any(String) });
  });

  it('hidden da 409, inexistente 404 y un id no uuid 404', async () => {
    const cookie = await adminCookie();
    const r = await seedReport({ status: 'hidden' });
    expect((await approveRoute(post(`/x`, cookie), ctx(r.id))).status).toBe(409);
    expect((await approveRoute(post(`/x`, cookie), ctx('00000000-0000-4000-8000-000000000000'))).status).toBe(404);
    expect((await approveRoute(post(`/x`, cookie), ctx('no-es-uuid'))).status).toBe(404);
  });
});

describe('PATCH /api/admin/reports/:id', () => {
  async function seedMedia(reportId: string) {
    const [m] = await db
      .insert(reportMedia)
      .values({ reportId, kind: 'image', originalKey: newMediaKey('image/jpeg') })
      .returning();
    return m!;
  }

  it('sin sesión da 401', async () => {
    const r = await seedReport();
    expect((await patchRoute(patch(r.id, { summary: 'x' }), ctx(r.id))).status).toBe(401);
  });

  it('edita resumen y original tal cual, con trim del resumen', async () => {
    const cookie = await adminCookie();
    const r = await seedReport();
    const res = await patchRoute(patch(r.id, { summary: '  Nuevo resumen  ', originalText: 'Hola, soy Ana' }, cookie), ctx(r.id));
    expect(res.status).toBe(200);
    expect(await statusOf(r.id)).toMatchObject({ summary: 'Nuevo resumen', originalText: 'Hola, soy Ana' });
  });

  it('excludeMediaIds marca excluded e includeMediaIds lo revierte', async () => {
    const cookie = await adminCookie();
    const r = await seedReport();
    const m = await seedMedia(r.id);
    expect((await patchRoute(patch(r.id, { excludeMediaIds: [m.id] }, cookie), ctx(r.id))).status).toBe(200);
    expect((await db.select().from(reportMedia).where(eq(reportMedia.id, m.id)))[0]!.excluded).toBe(true);
    expect((await patchRoute(patch(r.id, { includeMediaIds: [m.id] }, cookie), ctx(r.id))).status).toBe(200);
    expect((await db.select().from(reportMedia).where(eq(reportMedia.id, m.id)))[0]!.excluded).toBe(false);
  });

  it('sin campos, resumen vacío o campos desconocidos dan 400', async () => {
    const cookie = await adminCookie();
    const r = await seedReport();
    expect((await patchRoute(patch(r.id, {}, cookie), ctx(r.id))).status).toBe(400);
    expect((await patchRoute(patch(r.id, { summary: '   ' }, cookie), ctx(r.id))).status).toBe(400);
    expect((await patchRoute(patch(r.id, { summary: 'x', status: 'hidden' }, cookie), ctx(r.id))).status).toBe(400);
  });

  it('un id de media de otro reporte da 400 y no cambia nada', async () => {
    const cookie = await adminCookie();
    const r = await seedReport({ summary: 'original' });
    const other = await seedReport();
    const foreign = await seedMedia(other.id);
    const res = await patchRoute(patch(r.id, { summary: 'cambio', excludeMediaIds: [foreign.id] }, cookie), ctx(r.id));
    expect(res.status).toBe(400);
    expect((await statusOf(r.id)).summary).toBe('original');
    expect((await db.select().from(reportMedia).where(eq(reportMedia.id, foreign.id)))[0]!.excluded).toBe(false);
  });

  it('un reporte inexistente da 404', async () => {
    const cookie = await adminCookie();
    const id = '00000000-0000-4000-8000-000000000000';
    expect((await patchRoute(patch(id, { summary: 'x' }, cookie), ctx(id))).status).toBe(404);
  });
});

describe('POST /api/admin/reports/:id/channel/retry', () => {
  it('failed pasa a queued, limpia el error y encola', async () => {
    const cookie = await adminCookie();
    const r = await seedReport();
    const [p] = await db
      .insert(publications)
      .values({ reportId: r.id, target: 'channel', format: 'text', status: 'failed', error: 'boom' })
      .returning();
    const res = await retryRoute(post('/x', cookie), ctx(r.id));
    expect(res.status).toBe(200);
    const row = (await db.select().from(publications).where(eq(publications.id, p!.id)))[0]!;
    expect(row).toMatchObject({ status: 'queued', error: null });
    expect(enqueueJob).toHaveBeenCalledWith(QUEUES.publishChannel, { publicationId: p!.id });
  });

  it('si no está failed da 409 y no encola', async () => {
    const cookie = await adminCookie();
    const r = await seedReport();
    await db.insert(publications).values({ reportId: r.id, target: 'channel', format: 'text', status: 'queued' });
    expect((await retryRoute(post('/x', cookie), ctx(r.id))).status).toBe(409);
    const none = await seedReport();
    expect((await retryRoute(post('/x', cookie), ctx(none.id))).status).toBe(409);
    expect(enqueueJob).not.toHaveBeenCalled();
  });

  it('una queued vieja (nunca salió) se recupera en un click: se vuelve a encolar (R32)', async () => {
    const cookie = await adminCookie();
    const r = await seedReport();
    const [p] = await db
      .insert(publications)
      .values({ reportId: r.id, target: 'channel', format: 'text', status: 'queued', updatedAt: new Date(Date.now() - 11 * 60_000) })
      .returning();
    const res = await retryRoute(post('/x', cookie), ctx(r.id));
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ publicationId: p!.id, outcome: 'queued' });
    const row = (await db.select().from(publications).where(eq(publications.id, p!.id)))[0]!;
    expect(row.status).toBe('queued');
    expect(row.updatedAt.getTime()).toBeGreaterThan(Date.now() - 60_000);
    expect(enqueueJob).toHaveBeenCalledWith(QUEUES.publishChannel, { publicationId: p!.id });
  });

  it('una publishing vieja necesita dos clicks: el primero la deja failed con el aviso y no encola (R32)', async () => {
    const cookie = await adminCookie();
    const r = await seedReport();
    const [p] = await db
      .insert(publications)
      .values({ reportId: r.id, target: 'channel', format: 'text', status: 'publishing', updatedAt: new Date(Date.now() - 11 * 60_000) })
      .returning();
    const first = await retryRoute(post('/x', cookie), ctx(r.id));
    expect(first.status).toBe(200);
    expect(await first.json()).toEqual({ publicationId: p!.id, outcome: 'unconfirmed', message: CHANNEL_UNCONFIRMED_ERROR });
    expect((await db.select().from(publications).where(eq(publications.id, p!.id)))[0]).toMatchObject({
      status: 'failed',
      error: 'No se pudo confirmar. Revisá el Canal antes de reintentar.',
    });
    expect(enqueueJob).not.toHaveBeenCalled();

    const second = await retryRoute(post('/x', cookie), ctx(r.id));
    expect(await second.json()).toEqual({ publicationId: p!.id, outcome: 'queued' });
    expect((await db.select().from(publications).where(eq(publications.id, p!.id)))[0]).toMatchObject({ status: 'queued', error: null });
    expect(enqueueJob).toHaveBeenCalledWith(QUEUES.publishChannel, { publicationId: p!.id });
  });

  it('el botón aparece para failed y para queued/publishing de más de 10 min (R32)', () => {
    const now = new Date('2026-12-10T12:00:00Z');
    const ago = (min: number) => new Date(now.getTime() - min * 60_000);
    expect(canRetryChannel({ status: 'failed', updatedAt: ago(0) }, now)).toBe(true);
    expect(canRetryChannel({ status: 'queued', updatedAt: ago(11) }, now)).toBe(true);
    expect(canRetryChannel({ status: 'publishing', updatedAt: ago(11) }, now)).toBe(true);
    expect(canRetryChannel({ status: 'queued', updatedAt: ago(5) }, now)).toBe(false);
    expect(canRetryChannel({ status: 'publishing', updatedAt: ago(5) }, now)).toBe(false);
    expect(canRetryChannel({ status: 'published', updatedAt: ago(60) }, now)).toBe(false);
    expect(canRetryChannel(undefined, now)).toBe(false);
  });

  it('aprobar de nuevo re-encola una queued vieja sin crear otra publicación', async () => {
    const r = await seedReport({ status: 'approved', approvedAt: new Date() });
    const [p] = await db
      .insert(publications)
      .values({ reportId: r.id, target: 'channel', format: 'text', status: 'queued', updatedAt: new Date(Date.now() - 11 * 60_000) })
      .returning();
    const out = await approveReport(r.id, 'a');
    expect(out.channelPublicationId).toBeUndefined();
    expect(await pubsOf(r.id)).toHaveLength(1);
    expect(enqueueJob).toHaveBeenCalledWith(QUEUES.publishChannel, { publicationId: p!.id });
  });

  it('una publishing reciente da 409', async () => {
    const cookie = await adminCookie();
    const r = await seedReport();
    await db.insert(publications).values({ reportId: r.id, target: 'channel', format: 'text', status: 'publishing' });
    expect((await retryRoute(post('/x', cookie), ctx(r.id))).status).toBe(409);
    expect(enqueueJob).not.toHaveBeenCalled();
  });

  it('sin sesión da 401', async () => {
    const r = await seedReport();
    expect((await retryRoute(post('/x'), ctx(r.id))).status).toBe(401);
  });
});

describe('GET /api/admin/media/:key', () => {
  const call = (key: string, cookie?: string) =>
    getAdminMedia(
      new Request(`${BASE}/api/admin/media/${key}`, { headers: cookie ? { cookie } : {} }),
      { params: Promise.resolve({ key }) },
    );

  it('sin sesión da 401', async () => {
    expect((await call(newMediaKey('image/jpeg'))).status).toBe(401);
  });

  it('con sesión sirve el original de un reporte sin aprobar, con cabeceras privadas', async () => {
    const cookie = await adminCookie();
    const r = await seedReport();
    const originalKey = newMediaKey('image/jpeg');
    await new LocalDiskStorage(dir).put(originalKey, new Uint8Array([1, 2, 3]), 'image/jpeg');
    await db.insert(reportMedia).values({ reportId: r.id, kind: 'image', originalKey });
    const res = await call(originalKey, cookie);
    expect(res.status).toBe(200);
    expect(res.headers.get('cache-control')).toBe('private, no-store');
    expect(res.headers.get('x-content-type-options')).toBe('nosniff');
    expect((await res.arrayBuffer()).byteLength).toBe(3);
  });

  it('clave malformada o que no está en report_media da 404', async () => {
    const cookie = await adminCookie();
    expect((await call('../x', cookie)).status).toBe(404);
    expect((await call(newMediaKey('image/jpeg'), cookie)).status).toBe(404);
  });
});

describe('eventos', () => {
  it('un suscriptor recibe report.updated tras aprobar', async () => {
    const received: AdminEvent[] = [];
    const unsubscribe = await subscribeEvents((e) => received.push(e));
    const r = await seedReport();
    await approveReport(r.id, 'a');
    await vi.waitFor(() => expect(received.some((e) => e.type === 'report.updated' && e.reportId === r.id)).toBe(true), {
      timeout: 3000,
    });
    const pub = (await pubsOf(r.id))[0]!;
    await vi.waitFor(() => expect(received.some((e) => e.type === 'publication.updated' && e.publicationId === pub.id)).toBe(true), {
      timeout: 3000,
    });
    unsubscribe();
  });

  it('GET /api/admin/events: sin sesión 401; con sesión emite eventos y al abortar baja el suscriptor', async () => {
    expect((await eventsRoute(new Request(`${BASE}/api/admin/events`))).status).toBe(401);
    const cookie = await adminCookie();
    const ac = new AbortController();
    const res = await eventsRoute(new Request(`${BASE}/api/admin/events`, { headers: { cookie }, signal: ac.signal }));
    expect(res.status).toBe(200);
    expect(res.headers.get('content-type')).toContain('text/event-stream');
    const reader = res.body!.getReader();
    const first = new TextDecoder().decode((await reader.read()).value);
    expect(first).toContain(': conectado');
    await vi.waitFor(() => expect(subscriberCount()).toBe(1), { timeout: 3000 });
    const r = await seedReport();
    await approveReport(r.id, 'a');
    let text = '';
    await vi.waitFor(
      async () => {
        text += new TextDecoder().decode((await reader.read()).value);
        expect(text).toContain('event: report.updated');
      },
      { timeout: 3000 },
    );
    ac.abort();
    await vi.waitFor(() => expect(subscriberCount()).toBe(0), { timeout: 3000 });
  });

  it('si el cliente aborta DURANTE la suscripción (evento abort), igual se da de baja', async () => {
    const cookie = await adminCookie();
    await closeEventListener();
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    class SlowClient extends EventEmitter {
      async connect() {
        await gate;
      }
      async query() {}
      async end() {}
    }
    configureListenerForTests({ createClient: () => new SlowClient() as never });
    try {
      const ac = new AbortController();
      const res = await eventsRoute(new Request(`${BASE}/api/admin/events`, { headers: { cookie }, signal: ac.signal }));
      const reader = res.body!.getReader();
      // El primer chunk sale antes del await de subscribeEvents: el handler ya arrancó y sigue esperando el connect.
      expect(new TextDecoder().decode((await reader.read()).value)).toContain(': conectado');
      await vi.waitFor(() => expect(subscriberCount()).toBe(1));
      ac.abort();
      release();
      await vi.waitFor(() => expect(subscriberCount()).toBe(0), { timeout: 3000 });
      expect(busListenerCount()).toBe(0);
    } finally {
      release();
      await closeEventListener();
      configureListenerForTests();
    }
  });
});
