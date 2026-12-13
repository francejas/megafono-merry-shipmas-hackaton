import { eq } from 'drizzle-orm';
import { env } from '@/src/config/env';
import { db } from '@/src/db/client';
import { pushSubscriptions } from '@/src/db/schema';
import { describeError } from '@/src/errors';

/** Lo que lee el service worker del panel. Nunca lleva teléfonos ni nombres de vecinos. */
export interface PushPayload {
  title: string;
  body: string;
  url: string;
  urgent: boolean;
  reportId?: string;
}

export interface PushTarget {
  endpoint: string;
  keys: { p256dh: string; auth: string };
}

/** Envía un push a una suscripción. Rechaza con `statusCode` si el servicio de push responde error. */
export type PushSender = (sub: PushTarget, payload: string) => Promise<unknown>;

export interface PushDeps {
  sender?: PushSender;
}

let warned = false;
let configured = false;

async function defaultSender(): Promise<PushSender | null> {
  const { VAPID_PUBLIC_KEY, VAPID_PRIVATE_KEY, VAPID_SUBJECT } = env;
  if (!VAPID_PUBLIC_KEY || !VAPID_PRIVATE_KEY || !VAPID_SUBJECT) {
    if (!warned) {
      warned = true;
      console.warn('[push] faltan claves VAPID: no se envían notificaciones push');
    }
    return null;
  }
  const webpush = (await import('web-push')).default;
  if (!configured) {
    webpush.setVapidDetails(VAPID_SUBJECT, VAPID_PUBLIC_KEY, VAPID_PRIVATE_KEY);
    configured = true;
  }
  return (sub, payload) => webpush.sendNotification(sub, payload);
}

/** Manda el push a todos los admins suscriptos. Borra las suscripciones vencidas (404/410). */
export async function sendPushToAdmins(payload: PushPayload, deps: PushDeps = {}): Promise<void> {
  const sender = deps.sender ?? (await defaultSender());
  if (!sender) return;
  const subs = await db.select().from(pushSubscriptions);
  if (subs.length === 0) return;
  const body = JSON.stringify(payload);
  const results = await Promise.allSettled(
    subs.map((s) => sender({ endpoint: s.endpoint, keys: s.keys }, body)),
  );
  await Promise.all(
    results.map(async (r, i) => {
      if (r.status === 'fulfilled') return;
      const status = (r.reason as { statusCode?: number } | undefined)?.statusCode;
      if (status === 404 || status === 410) {
        await db.delete(pushSubscriptions).where(eq(pushSubscriptions.id, subs[i]!.id));
      } else {
        console.error('[push] falló el envío', { subscriptionId: subs[i]!.id, error: describeError(r.reason) });
      }
    }),
  );
}
