import { and, eq } from 'drizzle-orm';
import { z } from 'zod';
import { withAdmin } from '@/src/auth/guards';
import { env } from '@/src/config/env';
import { db } from '@/src/db/client';
import { publications, reportMedia, reports } from '@/src/db/schema';
import { notifyEvent } from '@/src/events/notify';
import { QUEUES, enqueueJob } from '@/src/jobs/boss';
import { MAX_HASHTAGS, countHashtags } from '@/src/domain/texts';
import { CAPTION_MAX, CAROUSEL_MIN } from '@/src/publish/instagram';
import { fetchStaleContainerStatuses, hasLiveInstagramPublication } from '@/src/publish/stale';
import {
  ReportNotApprovableError,
  ReportNotFoundError,
  approveInTx,
  enqueueAfterCommit,
} from '@/src/reports/approve';

const idSchema = z.uuid();
const bodySchema = z.object({
  format: z.enum(['post', 'carousel', 'story']),
  caption: z.string().trim().min(1),
});


/** Rechazo con respuesta HTTP propia: se lanza dentro de la transacción para que haga rollback. */
class Refusal extends Error {
  constructor(
    readonly body: { error: string; status?: string },
    readonly httpStatus: number,
  ) {
    super(body.error);
  }
}

/**
 * Publica en Instagram: si el reporte no estaba aprobado, lo aprueba en el mismo paso; crea la
 * publicación en `queued` y encola el trabajo después del commit.
 */
export const POST = withAdmin(async (req, { userId }, ctx: { params: Promise<{ id: string }> }) => {
  const id = idSchema.safeParse((await ctx.params).id);
  if (!id.success) return Response.json({ error: 'not_found' }, { status: 404 });
  const body = bodySchema.safeParse(await req.json().catch(() => null));
  if (!body.success) return Response.json({ error: 'invalid_body' }, { status: 400 });
  if (!env.IG_USER_ID || !env.IG_ACCESS_TOKEN) {
    return Response.json({ error: 'instagram_not_configured' }, { status: 503 });
  }
  const { format, caption } = body.data;
  // Límites de Instagram sobre la descripción que editó el admin (A-5).
  if (caption.length > CAPTION_MAX) {
    return Response.json(
      { error: 'caption_too_long', message: 'La descripción puede tener hasta 2.200 caracteres. Acortala y probá de nuevo.' },
      { status: 400 },
    );
  }
  if (countHashtags(caption) > MAX_HASHTAGS) {
    return Response.json(
      { error: 'too_many_hashtags', message: 'La descripción puede tener hasta 30 hashtags. Sacá algunos y probá de nuevo.' },
      { status: 400 },
    );
  }
  const reportId = id.data;

  try {
    // Meta se consulta antes de bloquear el reporte: una respuesta lenta no frena aprobar ni editar (A-2).
    const statuses = await fetchStaleContainerStatuses(reportId);
    const { publicationId, jobs } = await db.transaction(async (tx) => {
      const [report] = await tx.select().from(reports).where(eq(reports.id, reportId)).for('update');
      if (!report) throw new ReportNotFoundError();

      if (await hasLiveInstagramPublication(tx, reportId, statuses)) throw new Refusal({ error: 'instagram_in_progress' }, 409);

      const images = await tx
        .select({ id: reportMedia.id })
        .from(reportMedia)
        .where(and(eq(reportMedia.reportId, reportId), eq(reportMedia.kind, 'image'), eq(reportMedia.excluded, false)));
      if (images.length === 0) throw new Refusal({ error: 'no_images' }, 409);
      if (format === 'carousel' && images.length < CAROUSEL_MIN) throw new Refusal({ error: 'carousel_needs_2' }, 400);

      const approved = report.status === 'approved' || (report.status === 'resolved' && report.mediaApproved);
      const approval = approved ? { jobs: [] } : await approveInTx(tx, reportId, userId);

      const [pub] = await tx
        .insert(publications)
        .values({ reportId, target: 'instagram', format, caption, status: 'queued', publishedBy: userId })
        .returning({ id: publications.id });
      await notifyEvent(tx, { type: 'publication.updated', reportId, publicationId: pub!.id });
      return { publicationId: pub!.id, jobs: approval.jobs };
    });

    await enqueueAfterCommit(jobs, reportId);
    try {
      await enqueueJob(QUEUES.publishInstagram, { publicationId });
    } catch (err) {
      console.error('[instagram] no se pudo encolar la publicación', { reportId, publicationId, error: String(err) });
    }
    return Response.json({ publicationId }, { status: 202 });
  } catch (e) {
    if (e instanceof Refusal) return Response.json(e.body, { status: e.httpStatus });
    if (e instanceof ReportNotFoundError) return Response.json({ error: 'not_found' }, { status: 404 });
    if (e instanceof ReportNotApprovableError) {
      return Response.json({ error: 'not_approvable', status: e.status }, { status: 409 });
    }
    throw e;
  }
});
