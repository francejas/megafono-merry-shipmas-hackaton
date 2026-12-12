import { and, eq } from 'drizzle-orm';
import { z } from 'zod';
import { withAdmin } from '@/src/auth/guards';
import { db } from '@/src/db/client';
import { pushSubscriptions } from '@/src/db/schema';

// Solo https: evita que el servidor termine mandando pushes a hosts internos (SSRF).
const httpsUrl = z.url({ protocol: /^https$/ });

const subscribeSchema = z.object({
  endpoint: httpsUrl,
  keys: z.object({ p256dh: z.string().min(1), auth: z.string().min(1) }),
});
const unsubscribeSchema = z.object({ endpoint: httpsUrl });

const invalid = () => Response.json({ error: 'invalid_body' }, { status: 400 });

async function readJson(req: Request): Promise<unknown> {
  try {
    return await req.json();
  } catch {
    return undefined;
  }
}

/** Guarda (o actualiza, por endpoint) la suscripción push del admin logueado. */
export const POST = withAdmin(async (req, { userId }) => {
  const parsed = subscribeSchema.safeParse(await readJson(req));
  if (!parsed.success) return invalid();
  const { endpoint, keys } = parsed.data;
  const [existing] = await db
    .select({ id: pushSubscriptions.id, userId: pushSubscriptions.userId })
    .from(pushSubscriptions)
    .where(eq(pushSubscriptions.endpoint, endpoint));
  // Un endpoint identifica un navegador: si cambia de admin, pasa a la sesión actual.
  await db
    .insert(pushSubscriptions)
    .values({ userId, endpoint, keys })
    .onConflictDoUpdate({ target: pushSubscriptions.endpoint, set: { userId, keys } });
  return Response.json({ ok: true }, { status: existing ? 200 : 201 });
});

/** Desuscribe por endpoint. Solo borra las suscripciones del propio admin. */
export const DELETE = withAdmin(async (req, { userId }) => {
  const parsed = unsubscribeSchema.safeParse(await readJson(req));
  if (!parsed.success) return invalid();
  await db
    .delete(pushSubscriptions)
    .where(and(eq(pushSubscriptions.endpoint, parsed.data.endpoint), eq(pushSubscriptions.userId, userId)));
  return Response.json({ ok: true });
});
