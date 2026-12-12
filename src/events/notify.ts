import { sql } from 'drizzle-orm';
import type { db } from '@/src/db/client';

export const EVENTS_CHANNEL = 'alertas_events';

export type AdminEventType = 'report.created' | 'report.updated' | 'publication.updated' | 'channel.updated';

export interface AdminEvent {
  type: AdminEventType;
  /** Ausente en `channel.updated` (no es de un reporte). */
  reportId?: string;
  publicationId?: string;
}

/**
 * Emite un evento del panel con `pg_notify`. Dentro de una transacción se entrega recién al commit.
 * El payload lleva solo ids y tipo: nada de texto ni datos personales.
 */
export async function notifyEvent(executor: Pick<typeof db, 'execute'>, event: AdminEvent): Promise<void> {
  await executor.execute(sql`select pg_notify(${EVENTS_CHANNEL}, ${JSON.stringify(event)})`);
}
