import { and, desc, eq, inArray, or, sql } from 'drizzle-orm';
import { env } from '@/src/config/env';
import { parseWhatsAppWebhook, type InboundMessage } from '@/src/channels/whatsapp/parse';
import { verifySignature } from '@/src/channels/whatsapp/verify';
import { db } from '@/src/db/client';
import { contacts, conversations, messages } from '@/src/db/schema';
import { enqueueConversation } from '@/src/jobs/boss';

/** Verificación del webhook (Meta): devuelve `hub.challenge` si el token coincide. */
export async function GET(req: Request): Promise<Response> {
  const expected = env.WA_VERIFY_TOKEN;
  if (!expected) {
    console.error('[whatsapp-webhook] WA_VERIFY_TOKEN no está configurado: rechazo la verificación');
    return new Response('Forbidden', { status: 403 });
  }
  const params = new URL(req.url).searchParams;
  if (params.get('hub.mode') === 'subscribe' && params.get('hub.verify_token') === expected) {
    return new Response(params.get('hub.challenge') ?? '', { status: 200 });
  }
  return new Response('Forbidden', { status: 403 });
}

type Tx = Parameters<Parameters<typeof db.transaction>[0]>[0];

/**
 * Busca o crea el contacto del mensaje. La clave (`externalId`) es el BSUID, que Meta manda siempre y no cambia si
 * el vecino adopta un nombre de usuario; el número va en `phone`, puede faltar y no se borra cuando falta. Sin BSUID
 * (mensajes viejos) la clave es el número. Un contacto guardado por número pasa a la clave BSUID la primera vez que
 * llegan los dos juntos, así no se duplica ni pierde su conversación.
 */
async function upsertContact(tx: Tx, m: InboundMessage) {
  const keys = [m.userId, m.phone].filter((k): k is string => !!k);
  // Con BSUID no se busca por la columna phone: otro BSUID con el mismo número es otra persona (número reasignado).
  const found = await tx
    .select()
    .from(contacts)
    .where(
      and(
        eq(contacts.channel, 'whatsapp'),
        or(inArray(contacts.externalId, keys), !m.userId && m.phone ? eq(contacts.phone, m.phone) : undefined),
      ),
    )
    .orderBy(desc(contacts.updatedAt))
    // Serializa mensajes concurrentes del mismo contacto ya guardado (y su paso de número a BSUID).
    .for('update');
  const current =
    found.find((c) => c.externalId === m.userId) ??
    found.find((c) => c.externalId === m.phone) ??
    (m.userId ? undefined : found.find((c) => c.phone === m.phone));
  if (current) {
    const [updated] = await tx
      .update(contacts)
      .set({
        externalId: m.userId ?? current.externalId,
        phone: m.phone ?? current.phone,
        displayName: m.profileName ?? current.displayName,
      })
      .where(eq(contacts.id, current.id))
      .returning();
    return updated;
  }
  const [created] = await tx
    .insert(contacts)
    .values({ channel: 'whatsapp', externalId: keys[0]!, phone: m.phone ?? null, displayName: m.profileName ?? null })
    // DO UPDATE a propósito (no DO NOTHING): toma el lock de la fila y serializa primeros mensajes
    // concurrentes del mismo contacto, evitando conversaciones duplicadas.
    .onConflictDoUpdate({
      target: [contacts.channel, contacts.externalId],
      // Mantiene el nombre y el número actuales si el payload no los trae.
      set: {
        displayName: sql`coalesce(excluded.display_name, ${contacts.displayName})`,
        phone: sql`coalesce(excluded.phone, ${contacts.phone})`,
      },
    })
    .returning();
  return created;
}

/**
 * Guarda un mensaje entrante en una transacción. Devuelve el id de la conversación (también si el
 * wamid ya existía: el reintento de Meta repara un encolado perdido), o null si el contacto está bloqueado.
 */
async function storeInbound(m: InboundMessage): Promise<string | null> {
  return db.transaction(async (tx) => {
    const contact = await upsertContact(tx, m);
    if (contact.blocked) return null;

    let [conversation] = await tx
      .select({ id: conversations.id })
      .from(conversations)
      .where(and(eq(conversations.contactId, contact.id), eq(conversations.channel, 'whatsapp')))
      .orderBy(desc(conversations.createdAt))
      .limit(1);
    conversation ??= (
      await tx
        .insert(conversations)
        .values({ contactId: contact.id, channel: 'whatsapp' })
        .returning({ id: conversations.id })
    )[0];

    const inserted = await tx
      .insert(messages)
      .values({
        conversationId: conversation.id,
        direction: 'in',
        externalId: m.externalId,
        kind: m.kind,
        text: m.text ?? null,
        mediaKey: null,
        location: m.location ?? null,
        raw: m.raw,
      })
      .onConflictDoNothing({ target: messages.externalId })
      .returning({ id: messages.id });
    // Duplicado: no se reescribe nada, pero se devuelve la conversación para re-encolar.
    if (inserted.length === 0) return conversation.id;

    await tx.update(conversations).set({ lastInboundAt: m.timestamp }).where(eq(conversations.id, conversation.id));
    return conversation.id;
  });
}

export async function POST(req: Request): Promise<Response> {
  const appSecret = env.META_APP_SECRET;
  if (!appSecret) {
    console.error('[whatsapp-webhook] META_APP_SECRET no está configurado: no proceso mensajes sin firma');
    return new Response('Service Unavailable', { status: 503 });
  }

  const rawBody = await req.text();
  if (!verifySignature(rawBody, req.headers.get('x-hub-signature-256'), appSecret)) {
    return new Response('Invalid signature', { status: 401 });
  }

  let payload: unknown;
  try {
    payload = JSON.parse(rawBody);
  } catch {
    return new Response('Bad Request', { status: 400 });
  }

  // Se encola justo después de confirmar cada mensaje, así un fallo posterior del lote no pierde
  // encolados. Cualquier error (DB o cola) propaga 500 para que Meta reintente; el reintento
  // re-encola (enqueueConversation es idempotente: upsert + debounce).
  // Un toque de botón o de lista está completo por sí solo: se procesa ya, sin la ventana de silencio. Si había
  // texto esperando, el upsert adelanta ese mismo trabajo y todo se procesa junto, en orden. El texto, la media y
  // los audios conservan la ventana (DEBOUNCE_SECONDS).
  const enqueued = new Map<string, 'debounced' | 'now'>();
  for (const m of parseWhatsAppWebhook(payload)) {
    const conversationId = await storeInbound(m);
    if (!conversationId) continue;
    const mode = m.kind === 'button' ? 'now' : 'debounced';
    const previous = enqueued.get(conversationId);
    if (previous === 'now' || previous === mode) continue;
    if (mode === 'now') await enqueueConversation(conversationId, 0);
    else await enqueueConversation(conversationId);
    enqueued.set(conversationId, mode);
  }

  return new Response('OK', { status: 200 });
}
