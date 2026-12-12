import { z } from 'zod';
import { withAdmin } from '@/src/auth/guards';
import { ChannelNotRetryableError, ReportNotFoundError, retryChannelPublication } from '@/src/reports/approve';

const idSchema = z.uuid();

export const POST = withAdmin(async (_req, _admin, ctx: { params: Promise<{ id: string }> }) => {
  const id = idSchema.safeParse((await ctx.params).id);
  if (!id.success) return Response.json({ error: 'not_found' }, { status: 404 });
  try {
    return Response.json(await retryChannelPublication(id.data));
  } catch (e) {
    if (e instanceof ReportNotFoundError) return Response.json({ error: 'not_found' }, { status: 404 });
    if (e instanceof ChannelNotRetryableError) return Response.json({ error: 'not_retryable' }, { status: 409 });
    throw e;
  }
});
