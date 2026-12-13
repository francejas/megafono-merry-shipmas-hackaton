import { withAdmin } from '@/src/auth/guards';
import { parseBody, parseId, type IdContext } from '@/src/http';
import { updateReport, updateReportSchema } from '@/src/reports/edit';

/** Edita resumen, texto original y la exclusión de archivos. */
export const PATCH = withAdmin(async (req, _admin, ctx: IdContext) => {
  const id = await parseId(ctx);
  const body = await parseBody(req, updateReportSchema);
  return Response.json({ report: await updateReport(id, body) });
});
