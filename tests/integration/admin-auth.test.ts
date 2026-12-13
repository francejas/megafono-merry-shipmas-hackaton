/// <reference types="vite/types/importMeta.d.ts" />
import { eq } from 'drizzle-orm';
import { describe, expect, it } from 'vitest';
import { DELETE, POST } from '@/app/api/admin/push/subscribe/route';
import { auth } from '@/src/auth/auth';
import { createAdmin } from '@/src/auth/create-admin';
import { getAdmin, redirectIfSignedIn, requirePanelSession } from '@/src/auth/guards';
import { db } from '@/src/db/client';
import { publications, pushSubscriptions, reports, user } from '@/src/db/schema';
import { BASE, EMAIL, PASSWORD, adminCookie, authReq, insertReport, login } from './helpers';

const sub = (n = 1) => ({ endpoint: `https://push.example.com/send/${n}`, keys: { p256dh: `p256dh-${n}`, auth: `auth-${n}` } });

const subscribeReq = (method: 'POST' | 'DELETE', body: unknown, cookie: string) =>
  new Request(`${BASE}/api/admin/push/subscribe`, {
    method,
    headers: { 'content-type': 'application/json', origin: BASE, cookie },
    body: typeof body === 'string' ? body : JSON.stringify(body),
  });

describe('registro y login', () => {
  it('el registro público responde error y no crea el usuario', async () => {
    const res = await auth.handler(authReq('/sign-up/email', { email: 'intruso@example.com', password: PASSWORD, name: 'x' }));
    expect(res.status).toBeGreaterThanOrEqual(400);
    expect(await db.select().from(user)).toHaveLength(0);
  });

  it('el admin creado con createAdmin puede hacer sign-in y recibe cookie de sesión', async () => {
    await createAdmin(EMAIL, PASSWORD);
    const { res, cookie } = await login();
    expect(res.status).toBe(200);
    expect(cookie).toContain('session_token');
  });

  it('createAdmin rechaza claves cortas y emails repetidos', async () => {
    await expect(createAdmin(EMAIL, 'corta')).rejects.toThrow(/10 caracteres/);
    await createAdmin(EMAIL, PASSWORD);
    await expect(createAdmin(EMAIL.toUpperCase(), PASSWORD)).rejects.toThrow(/ya existe/i);
  });

  it('una contraseña incorrecta devuelve error', async () => {
    await createAdmin(EMAIL, PASSWORD);
    const { res, cookie } = await login(EMAIL, 'incorrecta-123456');
    expect(res.status).toBe(401);
    expect(cookie).toBe('');
  });

  it('el sexto intento fallido dentro de la ventana devuelve 429', async () => {
    await createAdmin(EMAIL, PASSWORD);
    const statuses: number[] = [];
    for (let i = 0; i < 6; i++) statuses.push((await login(EMAIL, 'incorrecta-123456', '10.9.9.9')).res.status);
    expect(statuses.slice(0, 5).every((s) => s === 401)).toBe(true);
    expect(statuses[5]).toBe(429);
  });
});

describe('guards', () => {
  it('getAdmin devuelve el userId, o null sin sesión', async () => {
    expect(await getAdmin(new Headers())).toBeNull();
    const cookie = await adminCookie();
    const [admin] = await db.select().from(user);
    expect(await getAdmin(new Headers({ cookie }))).toEqual({ userId: admin!.id });
  });

  it('el guard del layout sin sesión redirige a /admin/login', async () => {
    await expect(requirePanelSession(new Headers())).rejects.toMatchObject({
      digest: expect.stringMatching(/^NEXT_REDIRECT;.*;\/admin\/login;/),
    });
  });

  it('el guard del login redirige a /admin si ya hay sesión y deja pasar si no', async () => {
    await expect(redirectIfSignedIn(new Headers())).resolves.toBeUndefined();
    const cookie = await adminCookie();
    await expect(redirectIfSignedIn(new Headers({ cookie }))).rejects.toMatchObject({
      digest: expect.stringMatching(/^NEXT_REDIRECT;.*;\/admin;/),
    });
  });
});

it('toda ruta del panel rechaza sin sesión (401) y con un Origin ajeno o ausente (403), sin tocar nada', async () => {
  type Handler = (req: Request, ctx: unknown) => Promise<Response>;
  // Se buscan por carpeta: una ruta nueva sin `withAdmin` también hace fallar este test.
  const modules = import.meta.glob<Record<string, Handler>>('../../app/api/admin/**/route.ts', { eager: true });
  const routes = Object.entries(modules).flatMap(([path, handlers]) =>
    Object.entries(handlers).map(([method, handler]) => ({ name: `${method} ${path}`, method, handler })),
  );
  expect(routes).toHaveLength(10);
  const cookie = await adminCookie();
  const report = await insertReport();

  for (const { name, method, handler } of routes) {
    const body = method === 'GET' ? undefined : JSON.stringify(sub());
    const rejection = async (headers: Record<string, string>) => {
      const ctx = { params: Promise.resolve({ id: report.id, key: 'x' }) };
      const res = await handler(new Request(`${BASE}/x`, { method, headers, body }), ctx);
      return [res.status, await res.json()];
    };
    expect(await rejection({ origin: BASE }), name).toEqual([401, { error: 'unauthorized' }]);
    if (method === 'GET') continue;
    const forbidden = [403, { error: 'forbidden_origin' }];
    expect(await rejection({ cookie, origin: 'https://evil.example.com' }), name).toEqual(forbidden);
    expect(await rejection({ cookie }), name).toEqual(forbidden);
    // El Origin se mira antes que la sesión.
    expect(await rejection({}), name).toEqual(forbidden);
  }
  expect(await db.select().from(reports)).toEqual([report]);
  expect(await db.select().from(publications)).toEqual([]);
  expect(await db.select().from(pushSubscriptions)).toEqual([]);
});

describe('POST/DELETE /api/admin/push/subscribe', () => {
  it('con sesión da 201, guarda la fila con el userId y un reenvío actualiza (200)', async () => {
    const cookie = await adminCookie();
    const [admin] = await db.select().from(user);
    expect((await POST(subscribeReq('POST', sub(), cookie))).status).toBe(201);
    const again = { ...sub(), keys: { p256dh: 'nueva', auth: 'nueva' } };
    expect((await POST(subscribeReq('POST', again, cookie))).status).toBe(200);
    const rows = await db.select().from(pushSubscriptions);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ userId: admin!.id, endpoint: sub().endpoint, keys: { p256dh: 'nueva', auth: 'nueva' } });
  });

  it('un endpoint que no es https da 400 (SSRF)', async () => {
    const cookie = await adminCookie();
    const http = { ...sub(), endpoint: 'http://localhost/x' };
    expect((await POST(subscribeReq('POST', http, cookie))).status).toBe(400);
  });

  it('un body inválido da 400', async () => {
    const cookie = await adminCookie();
    expect((await POST(subscribeReq('POST', { endpoint: 'no-es-url', keys: {} }, cookie))).status).toBe(400);
    expect((await POST(subscribeReq('POST', 'no es json', cookie))).status).toBe(400);
  });

  it('DELETE borra solo las suscripciones propias', async () => {
    const cookie = await adminCookie();
    const [mine] = await db.select().from(user);
    await db.insert(user).values({ id: 'otra', name: 'otra', email: 'otra@example.com' });
    await db.insert(pushSubscriptions).values([
      { userId: mine!.id, ...sub(1) },
      { userId: 'otra', ...sub(2) },
    ]);
    expect((await DELETE(subscribeReq('DELETE', { endpoint: sub(2).endpoint }, cookie))).status).toBe(200);
    expect(await db.select().from(pushSubscriptions).where(eq(pushSubscriptions.userId, 'otra'))).toHaveLength(1);
    expect((await DELETE(subscribeReq('DELETE', { endpoint: sub(1).endpoint }, cookie))).status).toBe(200);
    expect(await db.select().from(pushSubscriptions).where(eq(pushSubscriptions.userId, mine!.id))).toHaveLength(0);
  });
});
