import { env, requireEnv } from '@/src/config/env';
import type { ButtonId } from '@/src/domain/conversation';

/*
 * Cliente mínimo de la WhatsApp Cloud API (Graph API).
 * Docs: https://developers.facebook.com/docs/whatsapp/cloud-api/reference/messages
 *       https://developers.facebook.com/docs/whatsapp/cloud-api/reference/media
 *       https://developers.facebook.com/documentation/business-messaging/whatsapp/business-scoped-user-ids
 * Límites de mensajes interactivos: hasta 3 botones de respuesta (título <= 20), cuerpo <= 1024.
 */

export interface WaButton {
  id: ButtonId;
  title: string;
}

export interface WhatsAppClient {
  /** Devuelve el wamid del mensaje enviado. */
  sendText(to: string, text: string): Promise<string>;
  /** Hasta 3 botones. */
  sendButtons(to: string, body: string, buttons: WaButton[]): Promise<string>;
  sendTemplate(to: string, name: string, params: string[], language?: string): Promise<string>;
  downloadMedia(mediaId: string): Promise<{ bytes: Uint8Array; mimeType: string }>;
}

export interface WhatsAppClientDeps {
  fetch?: typeof fetch;
}

/** Tope de cada llamada a la Graph API, incluida la lectura del cuerpo: una respuesta colgada no traba el trabajo. */
const CALL_TIMEOUT_MS = 30_000;
const MAX_BODY = 1024;
const MAX_TEXT = 4096;
const MAX_BUTTON_TITLE = 20;

/**
 * Los celulares argentinos llegan en el webhook como `549` + 10 dígitos, pero la Cloud API rechaza ese
 * formato con (#131030) "Recipient phone number not in allowed list" en el número de prueba. Sin el 9
 * (`54` + 10 dígitos) lo acepta y lo resuelve al mismo wa_id (verificado contra la API el 2026-12-11).
 */
export function toRecipient(waId: string): string {
  return /^549\d{10}$/.test(waId) ? `54${waId.slice(3)}` : waId;
}

/**
 * BSUID (business-scoped user ID): código de país ISO de dos letras, un punto y hasta 128 alfanuméricos
 * (`AR.1349120865530274191`); el BSUID padre lleva `ENT.` en el medio. Se manda completo, sin tocarlo.
 */
export function isBsuid(id: string): boolean {
  return /^[A-Z]{2}\.(?:ENT\.)?[A-Za-z0-9]{1,128}$/.test(id);
}

/**
 * A quién escribirle: al número si lo conocemos (anda hoy y mantiene a Meta mandando el número en los webhooks),
 * si no al BSUID, que es la clave del contacto cuando el vecino adoptó un nombre de usuario. `null` si no hay ninguno.
 */
export function contactRecipient(contact: { phone: string | null; externalId: string }): string | null {
  return contact.phone ?? (isBsuid(contact.externalId) ? contact.externalId : null);
}

function clip(s: string, max: number): string {
  return s.length <= max ? s : `${s.slice(0, max - 1)}…`;
}

/** Respuesta no 2xx de la Graph API; `status` distingue los fallos transitorios (429/5xx) y `code` es el de Meta, p. ej. 131047. */
export class WhatsAppApiError extends Error {
  constructor(
    message: string,
    readonly status: number,
    readonly code?: number,
  ) {
    super(message);
    this.name = 'WhatsAppApiError';
  }
}

async function failure(res: Response, what: string): Promise<WhatsAppApiError> {
  // Si el cuerpo no es JSON, alcanza con el status.
  const body = (await res.json().catch(() => null)) as { error?: { message?: string; code?: number } } | null;
  const detail = body?.error?.message;
  // Nunca se incluye el token ni los headers en el mensaje.
  return new WhatsAppApiError(`WhatsApp ${what} falló (${res.status})${detail ? `: ${detail}` : ''}`, res.status, body?.error?.code);
}

export function createWhatsAppClient(deps: WhatsAppClientDeps = {}): WhatsAppClient {
  const doFetch = (url: string, init: RequestInit) =>
    (deps.fetch ?? fetch)(url, { ...init, signal: AbortSignal.timeout(CALL_TIMEOUT_MS) });
  const base = () => `https://graph.facebook.com/${env.WA_GRAPH_VERSION}`;
  const auth = () => ({ Authorization: `Bearer ${requireEnv('WA_ACCESS_TOKEN')}` });

  /** `to` es un número (wa_id) o un BSUID: el BSUID va en `recipient` y no en `to` (si van los dos, gana `to`). */
  async function post(to: string, payload: Record<string, unknown>): Promise<string> {
    const res = await doFetch(`${base()}/${requireEnv('WA_PHONE_NUMBER_ID')}/messages`, {
      method: 'POST',
      headers: { ...auth(), 'Content-Type': 'application/json' },
      body: JSON.stringify({
        messaging_product: 'whatsapp',
        recipient_type: 'individual',
        ...(isBsuid(to) ? { recipient: to } : { to: toRecipient(to) }),
        ...payload,
      }),
    });
    if (!res.ok) throw await failure(res, 'envío');
    const json = (await res.json()) as { messages?: { id: string }[] };
    return json.messages?.[0]?.id ?? '';
  }

  return {
    sendText: (to, text) => post(to, { type: 'text', text: { body: clip(text, MAX_TEXT), preview_url: true } }),

    sendButtons: (to, body, buttons) =>
      post(to, {
        type: 'interactive',
        interactive: {
          type: 'button',
          body: { text: clip(body, MAX_BODY) },
          action: {
            buttons: buttons.map((b) => ({ type: 'reply', reply: { id: b.id, title: clip(b.title, MAX_BUTTON_TITLE) } })),
          },
        },
      }),

    sendTemplate: (to, name, params, language = 'es_AR') =>
      post(to, {
        type: 'template',
        template: {
          name,
          language: { code: language },
          ...(params.length
            ? { components: [{ type: 'body', parameters: params.map((text) => ({ type: 'text', text })) }] }
            : {}),
        },
      }),

    async downloadMedia(mediaId) {
      const meta = await doFetch(`${base()}/${encodeURIComponent(mediaId)}`, { headers: auth() });
      if (!meta.ok) throw await failure(meta, 'consulta de media');
      const { url, mime_type } = (await meta.json()) as { url: string; mime_type?: string };
      const file = await doFetch(url, { headers: auth() });
      if (!file.ok) throw await failure(file, 'descarga de media');
      return {
        bytes: new Uint8Array(await file.arrayBuffer()),
        mimeType: mime_type ?? file.headers.get('content-type') ?? 'application/octet-stream',
      };
    },
  };
}
