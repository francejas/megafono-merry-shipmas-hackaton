import { and, desc, eq, inArray } from 'drizzle-orm';
import { db } from '@/src/db/client';
import { publications, reports, type PublicationStatus, type ReportStatus } from '@/src/db/schema';
import { goesToChannel, type Category } from '@/src/domain/categories';
import { notifyEvent } from '@/src/events/notify';
import { QUEUES, enqueueJob, type QueueName } from '@/src/jobs/boss';
import type { Tx } from '@/src/reports/repo';

export class ReportNotFoundError extends Error {
  constructor() {
    super('report_not_found');
    this.name = 'ReportNotFoundError';
  }
}

export class ReportNotApprovableError extends Error {
  constructor(public readonly status: ReportStatus) {
    super(`report_not_approvable:${status}`);
    this.name = 'ReportNotApprovableError';
  }
}

export class ChannelNotRetryableError extends Error {
  constructor() {
    super('channel_not_retryable');
    this.name = 'ChannelNotRetryableError';
  }
}

export interface ApproveResult {
  status: ReportStatus;
  channelPublicationId?: string;
}

/** Una publicación del Canal en `queued` o `publishing` sin cambios por más de esto se considera trabada. */
export const STUCK_PUBLISHING_MS = 10 * 60_000;
export const CHANNEL_UNCONFIRMED_ERROR = 'No se pudo confirmar. Revisá el Canal antes de reintentar.';

const isStale = (p: { updatedAt: Date }, now: Date) => now.getTime() - p.updatedAt.getTime() > STUCK_PUBLISHING_MS;

/**
 * Si el detalle muestra "Reintentar Canal" para la última publicación del Canal (R32): cuando falló, o cuando
 * quedó trabada en `queued` o `publishing` por más de 10 minutos.
 */
export function canRetryChannel(
  last: { status: PublicationStatus; updatedAt: Date } | undefined,
  now: Date = new Date(),
): boolean {
  if (!last) return false;
  if (last.status === 'failed') return true;
  return (last.status === 'queued' || last.status === 'publishing') && isStale(last, now);
}

/** Estados de una publicación del Canal que ya cuentan como "hay una": no se crea otra. */
const LIVE_CHANNEL_STATUSES = ['queued', 'publishing', 'published'] as const;

/** Encola después del commit; si falla, se loguea (la aprobación ya quedó guardada). */
export async function enqueueAfterCommit(jobs: { queue: QueueName; data: object }[], reportId: string): Promise<void> {
  for (const j of jobs) {
    try {
      await enqueueJob(j.queue, j.data);
    } catch (err) {
      console.error('[approve] no se pudo encolar', { queue: j.queue, reportId, error: String(err) });
    }
  }
}

/**
 * Aprueba un reporte (todo en una transacción con el reporte bloqueado):
 * `visible`/`held` pasan a `approved`; `approved` y `resolved` conservan su estado. Un `held` que el vecino
 * ya dio por resuelto (`resolvedAt`) pasa a `resolved` (R25). Siempre deja
 * `mediaApproved`. Un `resolved` nunca crea publicación del Canal (R21). Si la categoría va al Canal y no hay una publicación viva, crea una en `queued`.
 */
export async function approveReport(reportId: string, userId: string): Promise<ApproveResult> {
  const { result, jobs } = await db.transaction((tx) => approveInTx(tx, reportId, userId));
  await enqueueAfterCommit(jobs, reportId);
  return result;
}

/**
 * Cuerpo de `approveReport` para correr dentro de una transacción ajena (ej. publicar en Instagram aprueba
 * en el mismo paso). Devuelve los trabajos que el llamador debe encolar con `enqueueAfterCommit` tras el commit.
 */
export async function approveInTx(
  tx: Tx,
  reportId: string,
  userId: string,
): Promise<{ result: ApproveResult; jobs: { queue: QueueName; data: object }[] }> {
  const [report] = await tx.select().from(reports).where(eq(reports.id, reportId)).for('update');
  if (!report) throw new ReportNotFoundError();
  if (report.status === 'hidden' || report.status === 'merged') throw new ReportNotApprovableError(report.status);

  const status: ReportStatus =
    report.status === 'resolved' || (report.status === 'held' && report.resolvedAt) ? 'resolved' : 'approved';
  const firstApproval = !report.approvedAt;
  await tx
    .update(reports)
    .set({
      status,
      mediaApproved: true,
      ...(firstApproval ? { approvedAt: new Date(), approvedBy: userId } : {}),
    })
    .where(eq(reports.id, reportId));

  const jobs: { queue: QueueName; data: object }[] = [{ queue: QUEUES.deriveMedia, data: { reportId } }];
  let channelPublicationId: string | undefined;
  // Un reporte resuelto no sale al Canal: publicarlo como alerta vigente desinformaría.
  if (status !== 'resolved' && goesToChannel(report.category as Category, report.subtype ?? undefined)) {
    const [live] = await tx
      .select({ id: publications.id, status: publications.status, updatedAt: publications.updatedAt })
      .from(publications)
      .where(
        and(
          eq(publications.reportId, reportId),
          eq(publications.target, 'channel'),
          inArray(publications.status, [...LIVE_CHANNEL_STATUSES]),
        ),
      )
      .limit(1);
    const [failed] = live
      ? []
      : await tx
          .select({ id: publications.id })
          .from(publications)
          .where(
            and(
              eq(publications.reportId, reportId),
              eq(publications.target, 'channel'),
              eq(publications.status, 'failed'),
            ),
          )
          .limit(1);
    if (live?.status === 'queued' && isStale(live, new Date())) {
      // Una `queued` vieja nunca salió (se perdió el encolado): se vuelve a encolar. El reclamo atómico
      // del handler hace inofensivo un trabajo de más. Una `publishing` vieja no se toca: la resuelve el reintento.
      await tx.update(publications).set({ status: 'queued' }).where(eq(publications.id, live.id));
      jobs.push({ queue: QUEUES.publishChannel, data: { publicationId: live.id } });
    }
    if (!live && !failed) {
      const [pub] = await tx
        .insert(publications)
        .values({ reportId, target: 'channel', format: 'text', status: 'queued', publishedBy: userId })
        .returning({ id: publications.id });
      channelPublicationId = pub!.id;
      jobs.push({ queue: QUEUES.publishChannel, data: { publicationId: pub!.id } });
      await notifyEvent(tx, { type: 'publication.updated', reportId, publicationId: pub!.id });
    }
  }
  await notifyEvent(tx, { type: 'report.updated', reportId });
  return { result: { status, ...(channelPublicationId ? { channelPublicationId } : {}) }, jobs };
}

export type RetryChannelResult =
  | { publicationId: string; outcome: 'queued' }
  | { publicationId: string; outcome: 'unconfirmed'; message: string };

/**
 * "Reintentar Canal" sobre la última publicación del Canal (R32):
 * - `failed`: vuelve a `queued` y se encola.
 * - `queued` de más de 10 min (nunca salió): se encola de nuevo, en un click.
 * - `publishing` de más de 10 min (puede haber salido): solo pasa a `failed` con "No se pudo confirmar…" y NO
 *   se encola. El admin ve el aviso, revisa el Canal y un segundo click (sobre la `failed`) la reintenta.
 */
export async function retryChannelPublication(reportId: string): Promise<RetryChannelResult> {
  const result = await db.transaction(async (tx): Promise<RetryChannelResult> => {
    const [report] = await tx.select({ id: reports.id }).from(reports).where(eq(reports.id, reportId)).for('update');
    if (!report) throw new ReportNotFoundError();
    const [last] = await tx
      .select()
      .from(publications)
      .where(and(eq(publications.reportId, reportId), eq(publications.target, 'channel')))
      .orderBy(desc(publications.createdAt))
      .limit(1);
    if (!last || !canRetryChannel(last)) throw new ChannelNotRetryableError();
    if (last.status === 'publishing') {
      // El worker se cayó a mitad de un envío: no se sabe si salió. Se deja constancia y no se reencola.
      const marked = await tx
        .update(publications)
        .set({ status: 'failed', error: CHANNEL_UNCONFIRMED_ERROR })
        .where(and(eq(publications.id, last.id), eq(publications.status, 'publishing')))
        .returning({ id: publications.id });
      if (marked.length === 0) throw new ChannelNotRetryableError();
      await notifyEvent(tx, { type: 'publication.updated', reportId, publicationId: last.id });
      return { publicationId: last.id, outcome: 'unconfirmed', message: CHANNEL_UNCONFIRMED_ERROR };
    }
    // `failed`, o `queued` vieja: queda `queued` (con updatedAt nuevo) y se encola.
    const changed = await tx
      .update(publications)
      .set({ status: 'queued', error: null })
      .where(and(eq(publications.id, last.id), eq(publications.status, last.status)))
      .returning({ id: publications.id });
    if (changed.length === 0) throw new ChannelNotRetryableError();
    await notifyEvent(tx, { type: 'publication.updated', reportId, publicationId: last.id });
    return { publicationId: last.id, outcome: 'queued' };
  });
  if (result.outcome === 'queued') {
    await enqueueAfterCommit([{ queue: QUEUES.publishChannel, data: { publicationId: result.publicationId } }], reportId);
  }
  return result;
}
