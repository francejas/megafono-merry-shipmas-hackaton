import { randomUUID } from 'node:crypto';
import { auth } from '@/src/auth/auth';
import { createAdmin } from '@/src/auth/create-admin';
import { db } from '@/src/db/client';
import { contacts, reports, session, user } from '@/src/db/schema';

export const BASE = 'http://localhost:3000';
export const EMAIL = 'ivan@example.com';
export const PASSWORD = 'una-clave-larga-123';

export const authReq = (path: string, body: unknown, ip = '10.0.0.1') =>
  new Request(`${BASE}/api/auth${path}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', origin: BASE, 'x-forwarded-for': ip },
    body: JSON.stringify(body),
  });

export async function login(email = EMAIL, password = PASSWORD, ip?: string) {
  const res = await auth.handler(authReq('/sign-in/email', { email, password }, ip));
  const cookie = res.headers
    .getSetCookie()
    .map((c) => c.split(';')[0])
    .join('; ');
  return { res, cookie };
}

let saved: { cookie: string; users: (typeof user.$inferSelect)[]; sessions: (typeof session.$inferSelect)[] } | undefined;

/**
 * Crea un admin con sesión y devuelve su cookie. El login real es lento a propósito (scrypt): se hace una vez por
 * archivo y después se reponen las mismas filas, que setup.ts borra antes de cada test.
 */
export async function adminCookie(): Promise<string> {
  if (saved) {
    await db.insert(user).values(saved.users);
    await db.insert(session).values(saved.sessions);
  } else {
    await createAdmin(EMAIL, PASSWORD);
    const { cookie } = await login();
    saved = { cookie, users: await db.select().from(user), sessions: await db.select().from(session) };
  }
  return saved.cookie;
}

export async function insertContact(o: Partial<typeof contacts.$inferInsert> = {}) {
  const [c] = await db
    .insert(contacts)
    .values({ channel: 'whatsapp', externalId: randomUUID(), phone: '5492230000092', ...o })
    .returning();
  return c!;
}

/** Un robo de moto, con un contacto nuevo si no se pasa `contactId`. */
export async function insertReport(o: Partial<typeof reports.$inferInsert> = {}) {
  const contactId = o.contactId ?? (await insertContact()).id;
  const [r] = await db
    .insert(reports)
    .values({ category: 'robo', subtype: 'moto', summary: 'Robo de moto', ...o, contactId })
    .returning();
  return r!;
}
