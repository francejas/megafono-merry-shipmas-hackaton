import { withAdmin } from '@/src/auth/guards';
import { parseId, type IdContext } from '@/src/http';
import { approveReport } from '@/src/reports/approve';

/** Aprueba el reporte. También la llama el service worker (acción de la notificación push). */
export const POST = withAdmin(async (_req, { userId }, ctx: IdContext) =>
  Response.json(await approveReport(await parseId(ctx), userId)),
);
