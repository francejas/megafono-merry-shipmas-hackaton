import { eq, sql } from 'drizzle-orm';
import { contactRecipient, createWhatsAppClient, type WhatsAppClient } from '@/src/channels/whatsapp/client';
import { db } from '@/src/db/client';
import { contacts, conversations, messages, reports } from '@/src/db/schema';
import { describeError } from '@/src/errors';

const DAY_MS = 24 * 3600_000;

export interface NotifyNeighborDeps {
  wa?: WhatsAppClient;
  now?: () => Date;
}

/**
 * Le escribe al vecino del reporte. WhatsApp solo deja mandar texto libre si él escribió hace menos de 24 h: fuera
 * de esa ventana sale la plantilla, o nada si no hay. Un envío fallido se loguea y nada más. Devuelve si salió.
 */
export async function notifyNeighbor(
  reportId: string,
  text: string,
  deps: NotifyNeighborDeps,
  template?: { name: string; params: string[] },
): Promise<boolean> {
  const now = deps.now?.() ?? new Date();
  const [row] = await db
    .select({ contact: contacts, conv: conversations })
    .from(reports)
    .innerJoin(contacts, eq(contacts.id, reports.contactId))
    .leftJoin(conversations, eq(conversations.contactId, contacts.id))
    .where(eq(reports.id, reportId))
    .orderBy(sql`${conversations.lastInboundAt} desc nulls last`)
    .limit(1);
  const to = row && contactRecipient(row.contact);
  if (!to) return false;

  const { conv } = row;
  const inWindow = !!conv?.lastInboundAt && now.getTime() - conv.lastInboundAt.getTime() < DAY_MS;
  if (!inWindow && !template) return false;
  let wamid: string;
  try {
    const wa = deps.wa ?? createWhatsAppClient();
    if (inWindow) {
      wamid = await wa.sendText(to, text);
    } else {
      const { name, params } = template!;
      wamid = await wa.sendTemplate(to, name, params);
      text = `[plantilla ${name}] ${params.join(', ')}`;
    }
  } catch (err) {
    console.error('[aviso al vecino] falló el envío', { reportId, error: describeError(err) });
    return false;
  }
  if (conv) {
    await db
      .insert(messages)
      .values({ conversationId: conv.id, direction: 'out', externalId: wamid || null, kind: 'text', text, processedAt: now })
      .onConflictDoNothing();
  }
  return true;
}
