import type { MessageKind, MessageLocation } from '@/src/db/schema';

/*
 * El vecino llega identificado por su número (`from`, `contacts[].wa_id`) y por su BSUID (business-scoped user ID:
 * `from_user_id`, `contacts[].user_id`), que Meta manda en todos los webhooks de mensajes desde abril de 2026.
 * Si el vecino adoptó un nombre de usuario, el número puede faltar: Meta solo lo incluye si hubo mensajes o llamadas
 * con ese número en los últimos 30 días o si está en la libreta de contactos. Siempre viene al menos uno de los dos.
 * Docs: https://developers.facebook.com/documentation/business-messaging/whatsapp/business-scoped-user-ids
 */
export type InboundMessage = {
  channel: 'whatsapp';
  externalId: string;
  /** Número del vecino (wa_id). Puede faltar si adoptó un nombre de usuario. */
  phone?: string;
  /** BSUID del vecino, p. ej. `AR.1349120865530274191`. No cambia si adopta o cambia su nombre de usuario. */
  userId?: string;
  profileName?: string;
  timestamp: Date;
  kind: MessageKind;
  text?: string;
  location?: MessageLocation;
  /** Mensaje completo tal como llegó de Meta. */
  raw: unknown;
};

type Obj = Record<string, unknown>;
const isObj = (v: unknown): v is Obj => typeof v === 'object' && v !== null && !Array.isArray(v);
const obj = (v: unknown): Obj => (isObj(v) ? v : {});
const str = (v: unknown): string | undefined => (typeof v === 'string' && v !== '' ? v : undefined);

/** Lo que tocó el vecino. Las listas ya no se mandan, pero una vieja todavía se puede contestar. */
function replyOf(m: Obj): Obj {
  const { button_reply, list_reply } = obj(m.interactive);
  return isObj(button_reply) ? button_reply : obj(list_reply);
}

/** Id del botón (o fila de lista, o botón de plantilla) que tocó el vecino, de un mensaje tal como llegó de Meta. */
export function buttonIdOf(raw: unknown): string | undefined {
  const m = obj(raw);
  return str(replyOf(m).id) ?? str(obj(m.button).payload);
}

/** Id para descargar el archivo de un audio, una imagen o un video. */
export function mediaIdOf(raw: unknown, kind: MessageKind): string | undefined {
  return str(obj(obj(raw)[kind]).id);
}

/** Datos de un vecino del bloque `contacts`, indexados por su número y por su BSUID. */
type ContactInfo = { name?: string; waId?: string; userId?: string };

function parseMessage(m: Obj, contacts: Map<string, ContactInfo>): InboundMessage | null {
  const externalId = str(m.id);
  const from = str(m.from);
  const fromUserId = str(m.from_user_id);
  if (!externalId || (!from && !fromUserId)) return null;
  const contact = (fromUserId && contacts.get(fromUserId)) || (from && contacts.get(from)) || undefined;

  const seconds = Number(m.timestamp);
  const base = {
    channel: 'whatsapp' as const,
    externalId,
    phone: from ?? contact?.waId,
    userId: fromUserId ?? contact?.userId,
    profileName: contact?.name,
    timestamp: Number.isFinite(seconds) && seconds > 0 ? new Date(seconds * 1000) : new Date(),
    raw: m,
  };

  switch (m.type) {
    case 'text':
      return { ...base, kind: 'text', text: str(obj(m.text).body) };
    case 'audio':
    case 'image':
    case 'video':
      return { ...base, kind: m.type, text: m.type === 'audio' ? undefined : str(obj(m[m.type]).caption) };
    case 'location': {
      const loc = isObj(m.location) ? m.location : null;
      if (!loc || typeof loc.latitude !== 'number' || typeof loc.longitude !== 'number') return null;
      const location: MessageLocation = { lat: loc.latitude, lng: loc.longitude };
      const name = str(loc.name);
      const address = str(loc.address);
      if (name) location.name = name;
      if (address) location.address = address;
      return { ...base, kind: 'location', location };
    }
    case 'interactive':
      return buttonIdOf(m) ? { ...base, kind: 'button', text: str(replyOf(m).title) } : null;
    case 'button': {
      // Respuesta a botón de plantilla.
      const text = str(obj(m.button).text);
      return buttonIdOf(m) || text ? { ...base, kind: 'button', text } : null;
    }
    default:
      return null; // sticker, document, reaction, unsupported…
  }
}

/** Extrae los mensajes entrantes de un payload del webhook de WhatsApp Cloud API. Ignora `statuses`. */
export function parseWhatsAppWebhook(body: unknown): InboundMessage[] {
  if (!isObj(body) || !Array.isArray(body.entry)) return [];
  const out: InboundMessage[] = [];
  for (const entry of body.entry) {
    if (!isObj(entry) || !Array.isArray(entry.changes)) continue;
    for (const change of entry.changes) {
      if (!isObj(change) || !isObj(change.value)) continue;
      const value = change.value;
      if (!Array.isArray(value.messages)) continue;
      const contacts = new Map<string, ContactInfo>();
      if (Array.isArray(value.contacts)) {
        for (const c of value.contacts) {
          if (!isObj(c)) continue;
          const info: ContactInfo = {
            name: isObj(c.profile) ? str(c.profile.name) : undefined,
            waId: str(c.wa_id),
            userId: str(c.user_id),
          };
          if (info.waId) contacts.set(info.waId, info);
          if (info.userId) contacts.set(info.userId, info);
        }
      }
      for (const m of value.messages) {
        if (!isObj(m)) continue;
        const parsed = parseMessage(m, contacts);
        if (parsed) out.push(parsed);
      }
    }
  }
  return out;
}
