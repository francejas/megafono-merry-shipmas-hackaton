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
  mediaId?: string;
  mimeType?: string;
  location?: MessageLocation;
  buttonId?: string;
  /** Mensaje completo tal como llegó de Meta. */
  raw: unknown;
};

type Obj = Record<string, unknown>;
const isObj = (v: unknown): v is Obj => typeof v === 'object' && v !== null && !Array.isArray(v);
const str = (v: unknown): string | undefined => (typeof v === 'string' && v !== '' ? v : undefined);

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
    case 'text': {
      const body = isObj(m.text) ? str(m.text.body) : undefined;
      return { ...base, kind: 'text', text: body };
    }
    case 'audio':
    case 'image':
    case 'video': {
      const media = isObj(m[m.type]) ? (m[m.type] as Obj) : {};
      return {
        ...base,
        kind: m.type,
        mediaId: str(media.id),
        mimeType: str(media.mime_type),
        text: m.type === 'audio' ? undefined : str(media.caption),
      };
    }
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
    case 'interactive': {
      const inter = isObj(m.interactive) ? m.interactive : {};
      const reply = isObj(inter.button_reply)
        ? inter.button_reply
        : isObj(inter.list_reply)
          ? inter.list_reply
          : null;
      const buttonId = reply ? str(reply.id) : undefined;
      if (!reply || !buttonId) return null;
      return { ...base, kind: 'button', buttonId, text: str(reply.title) };
    }
    case 'button': {
      // Respuesta a botón de plantilla.
      const btn = isObj(m.button) ? m.button : null;
      if (!btn) return null;
      const buttonId = str(btn.payload) ?? str(btn.text);
      if (!buttonId) return null;
      return { ...base, kind: 'button', buttonId, text: str(btn.text) };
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
