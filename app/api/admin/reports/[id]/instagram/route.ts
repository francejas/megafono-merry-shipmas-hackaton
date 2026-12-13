import { and, eq } from 'drizzle-orm';
import { z } from 'zod';
import { withAdmin } from '@/src/auth/guards';
import { env } from '@/src/config/env';
import { db } from '@/src/db/client';
import { publications, reportMedia, reports } from '@/src/db/schema';
import { notifyEvent } from '@/src/events/notify';
import { QUEUES } from '@/src/jobs/boss';
import { enqueueAfterCommit } from '@/src/jobs/enqueue';
import { isReviewed } from '@/src/domain/report-status';
import { MAX_HASHTAGS, countHashtags } from '@/src/domain/texts';
import { HttpError, notFound, parseBody, parseId, type IdContext } from '@/src/http';
import { CAPTION_MAX, CAROUSEL_MIN } from '@/src/publish/instagram';
import { fetchStaleContainerStatuses, hasLiveInstagramPublication } from '@/src/publish/stale';
import { approveInTx } from '@/src/reports/approve';

const bodySchema = z.object({
  format: z.enum(['post', 'carousel', 'story']),
  caption: z.string().trim().min(1),
});

/**
 * Publica en Instagram: si el reporte no estaba aprobado, lo aprueba en el mismo paso; crea la
 * publicación en `queued` y encola el trabajo después del commit.
 */
export const POST = withAdmin(async (req, { userId }, ctx: IdContext) => {
  const reportId = await parseId(ctx);
  const { format, caption } = await parseBody(req, bodySchema);
  if (!env.IG_USER_ID || !env.IG_ACCESS_TOKEN) throw new HttpError(503, { error: 'instagram_not_configured' });
  // Límites de Instagram sobre la descripción que editó el admin (A-5).
  if (caption.length > CAPTION_MAX) {
    throw new HttpError(400, {
      error: 'caption_too_long',
      message: 'La descripción puede tener hasta 2.200 caracteres. Acortala y probá de nuevo.',
    });
  }
  if (countHashtags(caption) > MAX_HASHTAGS) {
    throw new HttpError(400, {
      error: 'too_many_hashtags',
      message: 'La descripción puede tener hasta 30 hashtags. Sacá algunos y probá de nuevo.',
    });
  }

  // Meta se consulta antes de bloquear el reporte: una respuesta lenta no frena aprobar ni editar (A-2).
  const statuses = await fetchStaleContainerStatuses(reportId);
  const { publicationId, jobs } = await db.transaction(async (tx) => {
    const [report] = await tx.select().from(reports).where(eq(reports.id, reportId)).for('update');
    if (!report) throw notFound();

    if (await hasLiveInstagramPublication(tx, reportId, statuses)) throw new HttpError(409, { error: 'instagram_in_progress' });

    const images = await tx
      .select({ id: reportMedia.id })
      .from(reportMedia)
      .where(and(eq(reportMedia.reportId, reportId), eq(reportMedia.kind, 'image'), eq(reportMedia.excluded, false)));
    if (images.length === 0) throw new HttpError(409, { error: 'no_images' });
    if (format === 'carousel' && images.length < CAROUSEL_MIN) throw new HttpError(400, { error: 'carousel_needs_2' });

    const approval = isReviewed(report) ? { jobs: [] } : await approveInTx(tx, reportId, userId);

    const [pub] = await tx
      .insert(publications)
      .values({ reportId, target: 'instagram', format, caption, status: 'queued', publishedBy: userId })
      .returning({ id: publications.id });
    await notifyEvent(tx, { type: 'publication.updated', reportId, publicationId: pub!.id });
    return { publicationId: pub!.id, jobs: approval.jobs };
  });

  await enqueueAfterCommit([...jobs, { queue: QUEUES.publishInstagram, data: { publicationId } }]);
  return Response.json({ publicationId }, { status: 202 });
});
