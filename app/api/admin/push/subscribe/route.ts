import { and, eq } from 'drizzle-orm';
import { z } from 'zod';
import { withAdmin } from '@/src/auth/guards';
import { db } from '@/src/db/client';
import { pushSubscriptions } from '@/src/db/schema';
import { parseBody } from '@/src/http';

// Solo https: evita que el servidor termine mandando pushes a hosts internos (SSRF).
const httpsUrl = z.url({ protocol: /^https$/ });

const subscribeSchema = z.object({
  endpoint: httpsUrl,
  keys: z.object({ p256dh: z.string().min(1), auth: z.string().min(1) }),
});
const unsubscribeSchema = z.object({ endpoint: httpsUrl });

/** Guarda (o actualiza, por endpoint) la suscripción push del admin logueado. */
export const POST = withAdmin(async (req, { userId }) => {
  const { endpoint, keys } = await parseBody(req, subscribeSchema);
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
  const { endpoint } = await parseBody(req, unsubscribeSchema);
  await db
    .delete(pushSubscriptions)
    .where(and(eq(pushSubscriptions.endpoint, endpoint), eq(pushSubscriptions.userId, userId)));
  return Response.json({ ok: true });
});
