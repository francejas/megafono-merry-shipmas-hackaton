import { eq } from 'drizzle-orm';
import { describe, expect, it } from 'vitest';
import { DELETE, POST } from '@/app/api/admin/push/subscribe/route';
import { auth } from '@/src/auth/auth';
import { createAdmin } from '@/src/auth/create-admin';
import { redirectIfSignedIn, requireAdmin, requirePanelSession, UnauthorizedError } from '@/src/auth/guards';
import { db } from '@/src/db/client';
import { pushSubscriptions, user } from '@/src/db/schema';

const BASE = 'http://localhost:3000';
const EMAIL = 'ivan@example.com';
const PASSWORD = 'una-clave-larga-123';

const authReq = (path: string, body: unknown, ip = '10.0.0.1') =>
  new Request(`${BASE}/api/auth${path}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', origin: BASE, 'x-forwarded-for': ip },
    body: JSON.stringify(body),
  });

async function login(email = EMAIL, password = PASSWORD, ip?: string) {
  const res = await auth.handler(authReq('/sign-in/email', { email, password }, ip));
  const cookie = res.headers
    .getSetCookie()
    .map((c) => c.split(';')[0])
    .join('; ');
  return { res, cookie };
}

const sub = (n = 1) => ({ endpoint: `https://push.example.com/send/${n}`, keys: { p256dh: `p256dh-${n}`, auth: `auth-${n}` } });

const subscribeReq = (method: 'POST' | 'DELETE', body: unknown, cookie?: string, origin = BASE) =>
  new Request(`${BASE}/api/admin/push/subscribe`, {
    method,
    headers: { 'content-type': 'application/json', origin, ...(cookie ? { cookie } : {}) },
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
  it('requireAdmin sin sesión tira UnauthorizedError', async () => {
    await expect(requireAdmin(new Headers())).rejects.toBeInstanceOf(UnauthorizedError);
  });

  it('requireAdmin con sesión devuelve el userId', async () => {
    const created = await createAdmin(EMAIL, PASSWORD);
    const { cookie } = await login();
    await expect(requireAdmin(new Headers({ cookie }))).resolves.toEqual({ userId: created.id });
  });

  it('el guard del layout sin sesión redirige a /admin/login', async () => {
    await expect(requirePanelSession(new Headers())).rejects.toMatchObject({
      digest: expect.stringMatching(/^NEXT_REDIRECT;.*;\/admin\/login;/),
    });
  });

  it('el guard del login redirige a /admin si ya hay sesión y deja pasar si no', async () => {
    await expect(redirectIfSignedIn(new Headers())).resolves.toBeUndefined();
    await createAdmin(EMAIL, PASSWORD);
    const { cookie } = await login();
    await expect(redirectIfSignedIn(new Headers({ cookie }))).rejects.toMatchObject({
      digest: expect.stringMatching(/^NEXT_REDIRECT;.*;\/admin;/),
    });
  });
});

describe('POST/DELETE /api/admin/push/subscribe', () => {
  it('sin sesión da 401', async () => {
    expect((await POST(subscribeReq('POST', sub()))).status).toBe(401);
    expect((await DELETE(subscribeReq('DELETE', { endpoint: sub().endpoint }))).status).toBe(401);
    expect(await db.select().from(pushSubscriptions)).toHaveLength(0);
  });

  it('con sesión da 201, guarda la fila con el userId y un reenvío actualiza (200)', async () => {
    const admin = await createAdmin(EMAIL, PASSWORD);
    const { cookie } = await login();
    expect((await POST(subscribeReq('POST', sub(), cookie))).status).toBe(201);
    const again = { ...sub(), keys: { p256dh: 'nueva', auth: 'nueva' } };
    expect((await POST(subscribeReq('POST', again, cookie))).status).toBe(200);
    const rows = await db.select().from(pushSubscriptions);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ userId: admin.id, endpoint: sub().endpoint, keys: { p256dh: 'nueva', auth: 'nueva' } });
  });

  it('un Origin ajeno o ausente da 403 aunque haya sesión (CSRF)', async () => {
    await createAdmin(EMAIL, PASSWORD);
    const { cookie } = await login();
    expect((await POST(subscribeReq('POST', sub(), cookie, 'https://evil.example.com'))).status).toBe(403);
    const noOrigin = new Request(`${BASE}/api/admin/push/subscribe`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', cookie },
      body: JSON.stringify(sub()),
    });
    const res = await POST(noOrigin);
    expect(res.status).toBe(403);
    expect(await res.json()).toEqual({ error: 'forbidden_origin' });
    expect(await db.select().from(pushSubscriptions)).toHaveLength(0);
  });

  it('un endpoint que no es https da 400 (SSRF)', async () => {
    await createAdmin(EMAIL, PASSWORD);
    const { cookie } = await login();
    const http = { ...sub(), endpoint: 'http://localhost/x' };
    expect((await POST(subscribeReq('POST', http, cookie))).status).toBe(400);
  });

  it('un body inválido da 400', async () => {
    await createAdmin(EMAIL, PASSWORD);
    const { cookie } = await login();
    expect((await POST(subscribeReq('POST', { endpoint: 'no-es-url', keys: {} }, cookie))).status).toBe(400);
    expect((await POST(subscribeReq('POST', 'no es json', cookie))).status).toBe(400);
  });

  it('DELETE borra solo las suscripciones propias', async () => {
    const mine = await createAdmin(EMAIL, PASSWORD);
    const other = await createAdmin('otra@example.com', PASSWORD);
    await db.insert(pushSubscriptions).values([
      { userId: mine.id, ...sub(1) },
      { userId: other.id, ...sub(2) },
    ]);
    const { cookie } = await login();
    expect((await DELETE(subscribeReq('DELETE', { endpoint: sub(2).endpoint }, cookie))).status).toBe(200);
    expect(await db.select().from(pushSubscriptions).where(eq(pushSubscriptions.userId, other.id))).toHaveLength(1);
    expect((await DELETE(subscribeReq('DELETE', { endpoint: sub(1).endpoint }, cookie))).status).toBe(200);
    expect(await db.select().from(pushSubscriptions).where(eq(pushSubscriptions.userId, mine.id))).toHaveLength(0);
  });
});
