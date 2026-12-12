import { z } from 'zod';
import { withAdmin } from '@/src/auth/guards';
import { ReportNotFoundError } from '@/src/reports/approve';
import { MediaNotInReportError, updateReport, updateReportSchema } from '@/src/reports/edit';

const idSchema = z.uuid();

async function readJson(req: Request): Promise<unknown> {
  try {
    return await req.json();
  } catch {
    return undefined;
  }
}

/** Edita resumen, texto original y la exclusión de archivos. */
export const PATCH = withAdmin(async (req, _admin, ctx: { params: Promise<{ id: string }> }) => {
  const id = idSchema.safeParse((await ctx.params).id);
  if (!id.success) return Response.json({ error: 'not_found' }, { status: 404 });
  const body = updateReportSchema.safeParse(await readJson(req));
  if (!body.success) return Response.json({ error: 'invalid_body' }, { status: 400 });
  try {
    return Response.json({ report: await updateReport(id.data, body.data) });
  } catch (e) {
    if (e instanceof ReportNotFoundError) return Response.json({ error: 'not_found' }, { status: 404 });
    if (e instanceof MediaNotInReportError) return Response.json({ error: 'invalid_media' }, { status: 400 });
    throw e;
  }
});
