import { eq, sql } from 'drizzle-orm';
import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { POST as instagramRoute } from '@/app/api/admin/reports/[id]/instagram/route';
import type { WhatsAppClient } from '@/src/channels/whatsapp/client';
import { env } from '@/src/config/env';
import { db, pool } from '@/src/db/client';
import { contacts, conversations, messages, publications, reportMedia, reports } from '@/src/db/schema';
import { closeEventListener } from '@/src/events/listen';
import { UNCONFIRMED_ERROR } from '@/src/publish/stale';
import { approveReport } from '@/src/reports/approve';
import { runPublishInstagram } from '@/src/jobs/handlers/publish-instagram';

vi.mock('@/src/jobs/boss', async (orig) => ({
  ...(await orig<typeof import('@/src/jobs/boss')>()),
  enqueueJob: vi.fn(async () => {}),
}));
import { QUEUES, enqueueJob } from '@/src/jobs/boss';
import { BASE, adminCookie, insertContact, insertReport } from './helpers';

const mutableEnv = env as { IG_USER_ID?: string; IG_ACCESS_TOKEN?: string };

afterAll(async () => {
  await closeEventListener();
});
beforeEach(() => {
  vi.mocked(enqueueJob).mockClear();
  mutableEnv.IG_USER_ID = 'ig-user';
  mutableEnv.IG_ACCESS_TOKEN = 'SECRETO';
});

async function seed(o: { status?: 'visible' | 'approved'; images?: number; lastInboundAt?: Date | null } = {}) {
  const c = await insertContact();
  const [conv] = await db
    .insert(conversations)
    .values({ contactId: c.id, channel: 'whatsapp', lastInboundAt: o.lastInboundAt ?? null })
    .returning();
  const report = await insertReport({ contactId: c.id, category: 'pozo', subtype: null, summary: 'Pozo grande', status: o.status });
  for (let i = 0; i < (o.images ?? 1); i++) {
    await db.insert(reportMedia).values({ reportId: report.id, kind: 'image', originalKey: `o${i}.jpg`, derivedKey: `d${i}.jpg` });
  }
  return { report, conv: conv! };
}

const ctx = (id: string) => ({ params: Promise.resolve({ id }) });
const call = (id: string, body: unknown, cookie?: string, origin: string | null = BASE) =>
  instagramRoute(
    new Request(`${BASE}/x`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', ...(origin ? { origin } : {}), ...(cookie ? { cookie } : {}) },
      body: JSON.stringify(body),
    }),
    ctx(id),
  );
const pubsOf = (id: string) => db.select().from(publications).where(eq(publications.reportId, id));
const pubOf = async (id: string) => (await db.select().from(publications).where(eq(publications.id, id)))[0]!;

function fakeInstagram(opts: { containerStatus?: string; failCreate?: boolean; unavailable?: boolean } = {}) {
  const calls: string[] = [];
  const fn = vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
    const url = String(input);
    const method = init?.method ?? 'GET';
    calls.push(`${method} ${url.replace(/^https:\/\/graph\.instagram\.com\/v[\d.]+\//, '')}`);
    if (opts.unavailable) return Response.json({ error: { message: 'Service unavailable' } }, { status: 503 });
    if (method === 'POST' && url.endsWith('/media')) {
      return opts.failCreate
        ? Response.json({ error: { message: 'Imagen inválida', code: 9004 } }, { status: 400 })
        : Response.json({ id: 'c1' });
    }
    if (method === 'POST' && url.endsWith('/media_publish')) return Response.json({ id: 'm1' });
    if (url.includes('fields=status_code')) return Response.json({ status_code: opts.containerStatus ?? 'FINISHED' });
    if (url.includes('fields=permalink')) return Response.json({ permalink: 'https://www.instagram.com/p/abc/' });
    return Response.json({}, { status: 500 });
  });
  return { fn: fn as unknown as typeof fetch, calls };
}
const fakeWa = () => {
  const sendText = vi.fn(async () => 'wamid.1');
  return { wa: { sendText } as unknown as WhatsAppClient, sendText };
};
const queuedPub = async (reportId: string, extra: Partial<typeof publications.$inferInsert> = {}) =>
  (
    await db
      .insert(publications)
      .values({ reportId, target: 'instagram', format: 'post', caption: 'hola', status: 'queued', ...extra })
      .returning()
  )[0]!;

const run = (id: string, ig: { fn: typeof fetch }, wa: WhatsAppClient, now?: Date, lastAttempt = false) =>
  runPublishInstagram(id, { lastAttempt, fetch: ig.fn, sleep: async () => {}, userId: 'ig-user', token: 'SECRETO', wa, now: now && (() => now) });

describe('POST /api/admin/reports/:id/instagram', () => {
  it('aprueba un visible, crea la publicación en queued y encola los trabajos', async () => {
    const cookie = await adminCookie();
    const { report } = await seed();
    const res = await call(report.id, { format: 'post', caption: 'Hola' }, cookie);
    expect(res.status).toBe(202);
    const { publicationId } = (await res.json()) as { publicationId: string };
    expect((await db.select().from(reports).where(eq(reports.id, report.id)))[0]).toMatchObject({
      status: 'approved',
      mediaApproved: true,
    });
    expect(await pubOf(publicationId)).toMatchObject({ target: 'instagram', format: 'post', caption: 'Hola', status: 'queued' });
    expect(enqueueJob).toHaveBeenCalledWith(QUEUES.publishInstagram, { publicationId });
    expect(enqueueJob).toHaveBeenCalledWith(QUEUES.deriveMedia, { reportId: report.id });
  });

  it('un reporte ya aprobado no se vuelve a aprobar', async () => {
    const cookie = await adminCookie();
    const { report } = await seed({ status: 'approved' });
    expect((await call(report.id, { format: 'post', caption: 'Hola' }, cookie)).status).toBe(202);
    expect(vi.mocked(enqueueJob).mock.calls.map((c) => c[0])).toEqual([QUEUES.publishInstagram]);
  });

  it('un segundo POST con la primera en curso da 409', async () => {
    const cookie = await adminCookie();
    const { report } = await seed();
    expect((await call(report.id, { format: 'post', caption: 'Hola' }, cookie)).status).toBe(202);
    const again = await call(report.id, { format: 'post', caption: 'Hola' }, cookie);
    expect(again.status).toBe(409);
    expect(await again.json()).toEqual({ error: 'instagram_in_progress' });
    expect(await pubsOf(report.id)).toHaveLength(1);
  });

  it('sin imágenes da 409 no_images y no aprueba', async () => {
    const cookie = await adminCookie();
    const { report } = await seed({ images: 0 });
    const res = await call(report.id, { format: 'post', caption: 'Hola' }, cookie);
    expect(res.status).toBe(409);
    expect(await res.json()).toEqual({ error: 'no_images' });
    expect((await db.select().from(reports).where(eq(reports.id, report.id)))[0]!.status).toBe('visible');
  });

  it('un carrusel con una sola imagen da 400 carousel_needs_2', async () => {
    const cookie = await adminCookie();
    const { report } = await seed({ images: 1 });
    const res = await call(report.id, { format: 'carousel', caption: 'Hola' }, cookie);
    expect(res.status).toBe(400);
    expect(await res.json()).toEqual({ error: 'carousel_needs_2' });
  });

  it('descripción vacía o de más de 2.200 caracteres da 400', async () => {
    const cookie = await adminCookie();
    const { report } = await seed();
    expect((await call(report.id, { format: 'post', caption: '' }, cookie)).status).toBe(400);
    expect((await call(report.id, { format: 'post', caption: '   ' }, cookie)).status).toBe(400);
    expect((await call(report.id, { format: 'post', caption: 'x'.repeat(2201) }, cookie)).status).toBe(400);
    expect((await call(report.id, { format: 'reel', caption: 'x' }, cookie)).status).toBe(400);
  });

  it('con Origin ajeno da 403 y sin sesión 401', async () => {
    const cookie = await adminCookie();
    const { report } = await seed();
    expect((await call(report.id, { format: 'post', caption: 'x' }, cookie, 'https://evil.example.com')).status).toBe(403);
    expect((await call(report.id, { format: 'post', caption: 'x' })).status).toBe(401);
    expect(await pubsOf(report.id)).toHaveLength(0);
  });

  it('sin IG_USER_ID o IG_ACCESS_TOKEN da 503', async () => {
    const cookie = await adminCookie();
    const { report } = await seed();
    mutableEnv.IG_ACCESS_TOKEN = undefined;
    const res = await call(report.id, { format: 'post', caption: 'x' }, cookie);
    expect(res.status).toBe(503);
    expect(await res.json()).toEqual({ error: 'instagram_not_configured' });
    expect(await pubsOf(report.id)).toHaveLength(0);
  });
});

describe('runPublishInstagram', () => {
  it('publica, guarda externalId y permalink, y avisa al vecino que escribió hace 2 h', async () => {
    const now = new Date('2026-12-10T12:00:00Z');
    const { report, conv } = await seed({ status: 'approved', lastInboundAt: new Date(now.getTime() - 2 * 3600_000) });
    const pub = await queuedPub(report.id);
    const ig = fakeInstagram();
    const { wa, sendText } = fakeWa();
    await run(pub.id, ig, wa, now);
    expect(await pubOf(pub.id)).toMatchObject({
      status: 'published',
      externalId: 'm1',
      permalink: 'https://www.instagram.com/p/abc/',
      containerId: 'c1',
      error: null,
    });
    expect(sendText).toHaveBeenCalledWith('5492230000092', '¡Tu reporte salió en Instagram! https://www.instagram.com/p/abc/');
    const out = await db.select().from(messages).where(eq(messages.conversationId, conv.id));
    expect(out).toHaveLength(1);
    expect(out[0]).toMatchObject({ direction: 'out', externalId: 'wamid.1' });
  });

  it('a un vecino sin número (solo BSUID) le avisa a su BSUID', async () => {
    const now = new Date('2026-12-10T12:00:00Z');
    const { report, conv } = await seed({ status: 'approved', lastInboundAt: new Date(now.getTime() - 2 * 3600_000) });
    await db.update(contacts).set({ externalId: 'AR.1349120865530274191', phone: null }).where(eq(contacts.id, conv.contactId));
    const pub = await queuedPub(report.id);
    const { wa, sendText } = fakeWa();
    await run(pub.id, fakeInstagram(), wa, now);
    expect(sendText).toHaveBeenCalledWith('AR.1349120865530274191', '¡Tu reporte salió en Instagram! https://www.instagram.com/p/abc/');
  });

  it('si el vecino escribió hace 30 h no le manda nada', async () => {
    const now = new Date('2026-12-10T12:00:00Z');
    const { report } = await seed({ status: 'approved', lastInboundAt: new Date(now.getTime() - 30 * 3600_000) });
    const pub = await queuedPub(report.id);
    const { wa, sendText } = fakeWa();
    await run(pub.id, fakeInstagram(), wa, now);
    expect((await pubOf(pub.id)).status).toBe('published');
    expect(sendText).not.toHaveBeenCalled();
  });

  it('una falla al avisar no cambia el estado de la publicación', async () => {
    const now = new Date('2026-12-10T12:00:00Z');
    const { report } = await seed({ status: 'approved', lastInboundAt: new Date(now.getTime() - 3600_000) });
    const pub = await queuedPub(report.id);
    const spy = vi.spyOn(console, 'error').mockImplementation(() => {});
    const wa = { sendText: vi.fn(async () => Promise.reject(new Error('sin red'))) } as unknown as WhatsAppClient;
    await run(pub.id, fakeInstagram(), wa, now);
    spy.mockRestore();
    expect((await pubOf(pub.id)).status).toBe('published');
  });

  it('un error de Graph deja failed con el mensaje de Meta y no relanza', async () => {
    const { report } = await seed({ status: 'approved' });
    const pub = await queuedPub(report.id);
    const spy = vi.spyOn(console, 'error').mockImplementation(() => {});
    await run(pub.id, fakeInstagram({ failCreate: true }), fakeWa().wa);
    spy.mockRestore();
    const row = await pubOf(pub.id);
    expect(row.status).toBe('failed');
    expect(row.error).toContain('Imagen inválida');
    expect(row.error).not.toContain('SECRETO');
  });

  it('un error que no es de Graph guarda un mensaje fijo y el log no lleva el mensaje crudo (A-6)', async () => {
    const { report } = await seed({ status: 'approved' });
    const pub = await queuedPub(report.id);
    const log = vi.spyOn(console, 'error').mockImplementation(() => {});
    const boom = {
      fn: (async () => {
        throw new Error('Failed query: insert into baileys_auth params: CLAVE-SECRETA');
      }) as unknown as typeof fetch,
    };
    await run(pub.id, boom, fakeWa().wa);
    const logged = log.mock.calls.flat().map((x) => (typeof x === 'string' ? x : JSON.stringify(x))).join(' ');
    log.mockRestore();
    const row = await pubOf(pub.id);
    expect(row.status).toBe('failed');
    expect(row.error).toBe('No se pudo publicar en Instagram por un error interno. Probá de nuevo en un rato.');
    expect(logged).not.toContain('CLAVE-SECRETA');
  });

  it('un reintento con el contenedor ya PUBLISHED no vuelve a publicar', async () => {
    const { report } = await seed({ status: 'approved' });
    const pub = await queuedPub(report.id, { status: 'publishing', containerId: 'c1' });
    const ig = fakeInstagram({ containerStatus: 'PUBLISHED' });
    await run(pub.id, ig, fakeWa().wa);
    expect((await pubOf(pub.id)).status).toBe('published');
    expect(ig.calls.some((c) => c.startsWith('POST'))).toBe(false);
  });

  it('un reintento con contenedor guardado y sin publicar retoma sin crear otro', async () => {
    const { report } = await seed({ status: 'approved' });
    const pub = await queuedPub(report.id, { status: 'publishing', containerId: 'c1' });
    const ig = fakeInstagram({ containerStatus: 'FINISHED' });
    await run(pub.id, ig, fakeWa().wa);
    expect((await pubOf(pub.id)).status).toBe('published');
    expect(ig.calls.filter((c) => c.endsWith('/media'))).toHaveLength(0);
    expect(ig.calls.filter((c) => c.endsWith('/media_publish'))).toHaveLength(1);
  });

  it('una publicación ya published no hace nada', async () => {
    const { report } = await seed({ status: 'approved' });
    const pub = await queuedPub(report.id, { status: 'published', externalId: 'm0' });
    const ig = fakeInstagram();
    await run(pub.id, ig, fakeWa().wa);
    expect(ig.calls).toHaveLength(0);
  });

  it('usa solo derivados de imágenes no excluidas, ordenados, y arma la URL pública', async () => {
    const { report } = await seed({ status: 'approved', images: 3 });
    await db.update(reportMedia).set({ excluded: true }).where(eq(reportMedia.originalKey, 'o0.jpg'));
    const pub = await queuedPub(report.id, { format: 'carousel' });
    const bodies: Record<string, unknown>[] = [];
    const ig = fakeInstagram();
    const inner = ig.fn;
    const fn = (async (u: string | URL | Request, init?: RequestInit) => {
      if (init?.body) bodies.push(JSON.parse(String(init.body)));
      return inner(u, init);
    }) as typeof fetch;
    await run(pub.id, { fn }, fakeWa().wa);
    const urls = bodies.filter((b) => b.is_carousel_item).map((b) => b.image_url);
    expect(urls).toHaveLength(2);
    expect(urls.every((u) => String(u).startsWith(`${env.MEDIA_PUBLIC_BASE_URL}/media/d`))).toBe(true);
    expect(urls.some((u) => String(u).endsWith('/d0.jpg'))).toBe(false);
  });
});

describe('publicaciones trabadas (R23)', () => {
  const MIN = 60_000;
  const aged = (minutes: number) => new Date(Date.now() - minutes * MIN);

  it('una queued de 25 minutos no bloquea: queda failed y el POST nuevo da 202', async () => {
    const cookie = await adminCookie();
    const { report } = await seed({ status: 'approved' });
    const old = await queuedPub(report.id, { updatedAt: aged(25) });
    const res = await call(report.id, { format: 'post', caption: 'Hola' }, cookie);
    expect(res.status).toBe(202);
    expect(await pubOf(old.id)).toMatchObject({ status: 'failed', error: UNCONFIRMED_ERROR });
  });

  it('una publishing de 25 minutos con contenedor PUBLISHED pasa a published y no bloquea', async () => {
    const cookie = await adminCookie();
    const { report } = await seed({ status: 'approved' });
    const old = await queuedPub(report.id, { status: 'publishing', containerId: 'c1', updatedAt: aged(25) });
    const spy = vi.spyOn(globalThis, 'fetch').mockImplementation(async () => Response.json({ status_code: 'PUBLISHED' }));
    try {
      const res = await call(report.id, { format: 'post', caption: 'Hola' }, cookie);
      expect(res.status).toBe(202);
    } finally {
      spy.mockRestore();
    }
    expect(await pubOf(old.id)).toMatchObject({ status: 'published', error: null });
  });

  it('una publishing de 25 minutos cuyo contenedor no está PUBLISHED pasa a failed', async () => {
    const cookie = await adminCookie();
    const { report } = await seed({ status: 'approved' });
    const old = await queuedPub(report.id, { status: 'publishing', containerId: 'c1', updatedAt: aged(25) });
    const spy = vi.spyOn(globalThis, 'fetch').mockImplementation(async () => Response.json({ status_code: 'IN_PROGRESS' }));
    try {
      expect((await call(report.id, { format: 'post', caption: 'Hola' }, cookie)).status).toBe(202);
    } finally {
      spy.mockRestore();
    }
    expect(await pubOf(old.id)).toMatchObject({ status: 'failed', error: UNCONFIRMED_ERROR });
  });

  it('la consulta del contenedor corre fuera del bloqueo del reporte (A-2)', async () => {
    const cookie = await adminCookie();
    const { report } = await seed({ status: 'approved' });
    await queuedPub(report.id, { status: 'publishing', containerId: 'c1', updatedAt: aged(25) });
    let lockedDuringFetch: boolean | null = null;
    const spy = vi.spyOn(globalThis, 'fetch').mockImplementation(async () => {
      // Otra conexión intenta bloquear el reporte mientras Meta "contesta": no tiene que estar tomado.
      const client = await pool.connect();
      try {
        await client.query('begin');
        await client.query('select id from reports where id = $1 for update nowait', [report.id]);
        lockedDuringFetch = false;
      } catch {
        lockedDuringFetch = true;
      } finally {
        await client.query('rollback');
        client.release();
      }
      return Response.json({ status_code: 'PUBLISHED' });
    });
    try {
      expect((await call(report.id, { format: 'post', caption: 'Hola' }, cookie)).status).toBe(202);
    } finally {
      spy.mockRestore();
    }
    expect(lockedDuringFetch).toBe(false);
  });

  it('descripción con más de 30 hashtags o de más de 2.200 caracteres: 400 con un mensaje claro (A-5)', async () => {
    const cookie = await adminCookie();
    const { report } = await seed({ status: 'approved' });
    const tags = Array.from({ length: 31 }, (_, i) => `#tag${i}`).join(' ');
    const many = await call(report.id, { format: 'post', caption: `Hola ${tags}` }, cookie);
    expect(many.status).toBe(400);
    expect(await many.json()).toEqual({
      error: 'too_many_hashtags',
      message: 'La descripción puede tener hasta 30 hashtags. Sacá algunos y probá de nuevo.',
    });
    const long = await call(report.id, { format: 'post', caption: 'a'.repeat(2201) }, cookie);
    expect(long.status).toBe(400);
    expect(await long.json()).toEqual({
      error: 'caption_too_long',
      message: 'La descripción puede tener hasta 2.200 caracteres. Acortala y probá de nuevo.',
    });
    const ok = await call(report.id, { format: 'post', caption: `Hola ${Array.from({ length: 30 }, (_, i) => `#t${i}`).join(' ')}` }, cookie);
    expect(ok.status).toBe(202);
  });

  it('una en curso de menos de 20 minutos sigue bloqueando con 409', async () => {
    const cookie = await adminCookie();
    const { report } = await seed({ status: 'approved' });
    await queuedPub(report.id, { updatedAt: aged(5) });
    expect((await call(report.id, { format: 'post', caption: 'Hola' }, cookie)).status).toBe(409);
  });

  it('un error transitorio en el último intento deja failed sin relanzar; en otro intento relanza', async () => {
    const { report } = await seed({ status: 'approved' });
    const pub = await queuedPub(report.id);
    const spy = vi.spyOn(console, 'error').mockImplementation(() => {});
    await expect(run(pub.id, fakeInstagram({ unavailable: true }), fakeWa().wa)).rejects.toThrow(/503/);
    expect((await pubOf(pub.id)).status).toBe('publishing');
    await run(pub.id, fakeInstagram({ unavailable: true }), fakeWa().wa, undefined, true);
    spy.mockRestore();
    expect(await pubOf(pub.id)).toMatchObject({ status: 'failed', error: UNCONFIRMED_ERROR });
  });
});

/** Corre `fn` y le cambia la publicación cuando ya la leyó y está por escribirla: su UPDATE espera el commit de este. */
async function changeMidway<T>(id: string, set: Partial<typeof publications.$inferInsert>, fn: () => Promise<T>): Promise<T> {
  const { running } = await db.transaction(async (tx) => {
    await tx.update(publications).set(set).where(eq(publications.id, id));
    const running = fn();
    await vi.waitFor(
      async () => {
        const waiting = sql`select 1 from pg_stat_activity where datname = current_database() and wait_event_type = 'Lock'`;
        expect((await db.execute(waiting)).rows).toHaveLength(1);
      },
      { interval: 5 },
    );
    return { running };
  });
  return running;
}

describe('el trabajo y el panel sobre la misma publicación a la vez', () => {
  it('si el panel la da por fallida justo antes del reclamo, el trabajo no publica', async () => {
    const { report } = await seed({ status: 'approved' });
    const pub = await queuedPub(report.id);
    const ig = fakeInstagram();
    await changeMidway(pub.id, { status: 'failed', error: UNCONFIRMED_ERROR }, () => run(pub.id, ig, fakeWa().wa));
    expect(ig.calls).toEqual([]);
    expect(await pubOf(pub.id)).toMatchObject({ status: 'failed', error: UNCONFIRMED_ERROR });
  });

  it.each([
    { name: 'reclama', before: 'queued', set: { status: 'publishing' } },
    { name: 'avanza con', before: 'publishing', set: { containerId: 'c1' } },
  ] as const)('si el trabajo $name una trabada, el panel no la da por fallida y sigue bloqueando', async ({ before, set }) => {
    const cookie = await adminCookie();
    const { report } = await seed({ status: 'approved' });
    const pub = await queuedPub(report.id, { status: before, updatedAt: new Date(Date.now() - 25 * 60_000) });
    const res = await changeMidway(pub.id, set, () => call(report.id, { format: 'post', caption: 'Hola' }, cookie));
    expect(res.status).toBe(409);
    expect(await pubOf(pub.id)).toMatchObject({ status: 'publishing', error: null });
  });

  it('si el Canal reclama una queued vieja mientras se aprueba de nuevo, no se vuelve a encolar', async () => {
    const report = await insertReport({ status: 'approved' });
    const pub = await queuedPub(report.id, { target: 'channel', format: 'text', updatedAt: new Date(Date.now() - 11 * 60_000) });
    await changeMidway(pub.id, { status: 'publishing' }, () => approveReport(report.id, 'admin-1'));
    expect((await pubOf(pub.id)).status).toBe('publishing');
    expect(vi.mocked(enqueueJob).mock.calls.map((c) => c[0])).toEqual([QUEUES.deriveMedia]);
  });
});

describe('orden de las imágenes (R22)', () => {
  async function seedOrdered(format: 'post' | 'carousel') {
    const { report } = await seed({ status: 'approved', images: 0 });
    // ids (uuid) en un orden y createdAt en otro: manda createdAt.
    const rows = [
      { key: 'dC', at: '2026-12-10T10:00:03Z' },
      { key: 'dA', at: '2026-12-10T10:00:01Z' },
      { key: 'dB', at: '2026-12-10T10:00:02Z' },
    ];
    for (const r of rows) {
      await db.insert(reportMedia).values({
        reportId: report.id,
        kind: 'image',
        originalKey: `o${r.key}`,
        derivedKey: r.key,
        createdAt: new Date(r.at),
      });
    }
    return { report, pub: await queuedPub(report.id, { format }) };
  }
  const capture = () => {
    const bodies: Record<string, unknown>[] = [];
    const inner = fakeInstagram().fn;
    const fn = (async (u: string | URL | Request, init?: RequestInit) => {
      if (init?.body) bodies.push(JSON.parse(String(init.body)));
      return inner(u, init);
    }) as typeof fetch;
    return { fn, bodies };
  };

  it('un post publica la primera por createdAt', async () => {
    const { pub } = await seedOrdered('post');
    const c = capture();
    await run(pub.id, c, fakeWa().wa);
    expect(String(c.bodies[0]!.image_url)).toBe(`${env.MEDIA_PUBLIC_BASE_URL}/media/dA`);
  });

  it('un carrusel sigue el orden de createdAt', async () => {
    const { pub } = await seedOrdered('carousel');
    const c = capture();
    await run(pub.id, c, fakeWa().wa);
    const urls = c.bodies.filter((b) => b.is_carousel_item).map((b) => String(b.image_url).split('/').pop());
    expect(urls).toEqual(['dA', 'dB', 'dC']);
  });
});

describe('error después de media_publish (I-3)', () => {
  it('si falla el guardado de published nunca queda failed y el reintento cierra sin publicar de nuevo', async () => {
    const { report } = await seed({ status: 'approved' });
    const pub = await queuedPub(report.id, { status: 'publishing' });
    const first = fakeInstagram();
    const spy = vi.spyOn(db, 'transaction').mockRejectedValueOnce(new Error('db caído'));
    await expect(run(pub.id, first, fakeWa().wa)).rejects.toThrow('db caído');
    spy.mockRestore();
    expect(await pubOf(pub.id)).toMatchObject({ status: 'publishing', externalId: 'm1', containerId: 'c1' });
    expect(first.calls.filter((c) => c.endsWith('/media_publish'))).toHaveLength(1);

    const retry = fakeInstagram({ containerStatus: 'PUBLISHED' });
    await run(pub.id, retry, fakeWa().wa);
    expect(await pubOf(pub.id)).toMatchObject({ status: 'published', externalId: 'm1' });
    expect(retry.calls.some((c) => c.startsWith('POST'))).toBe(false);
  });

  it('sin lastInboundAt en la conversación más nueva usa la que sí tiene fecha', async () => {
    const now = new Date('2026-12-10T12:00:00Z');
    const { report, conv } = await seed({ status: 'approved', lastInboundAt: new Date(now.getTime() - 3600_000) });
    await db.insert(conversations).values({ contactId: conv.contactId, channel: 'whatsapp', lastInboundAt: null });
    const pub = await queuedPub(report.id);
    const { wa, sendText } = fakeWa();
    await run(pub.id, fakeInstagram(), wa, now);
    expect(sendText).toHaveBeenCalledTimes(1);
  });
});
