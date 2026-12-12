import { z } from 'zod';
import { withAdmin } from '@/src/auth/guards';
import { approveReport, ReportNotApprovableError, ReportNotFoundError } from '@/src/reports/approve';

const idSchema = z.uuid();

/** Aprueba el reporte. También la llama el service worker (acción de la notificación push). */
export const POST = withAdmin(async (_req, { userId }, ctx: { params: Promise<{ id: string }> }) => {
  const id = idSchema.safeParse((await ctx.params).id);
  if (!id.success) return Response.json({ error: 'not_found' }, { status: 404 });
  try {
    return Response.json(await approveReport(id.data, userId));
  } catch (e) {
    if (e instanceof ReportNotFoundError) return Response.json({ error: 'not_found' }, { status: 404 });
    if (e instanceof ReportNotApprovableError) {
      return Response.json({ error: 'not_approvable', status: e.status }, { status: 409 });
    }
    throw e;
  }
});
