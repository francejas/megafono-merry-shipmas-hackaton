import { withAdmin } from '@/src/auth/guards';
import { parseId, type IdContext } from '@/src/http';
import { retryChannelPublication } from '@/src/reports/approve';

export const POST = withAdmin(async (_req, _admin, ctx: IdContext) =>
  Response.json(await retryChannelPublication(await parseId(ctx))),
);
