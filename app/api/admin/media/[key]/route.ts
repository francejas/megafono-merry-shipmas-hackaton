import { eq, or } from 'drizzle-orm';
import { withAdmin } from '@/src/auth/guards';
import { db } from '@/src/db/client';
import { reportMedia } from '@/src/db/schema';
import { MEDIA_KEY_FORMAT } from '@/src/media/keys';
import { getMediaStorage } from '@/src/media/storage-instance';

const notFound = () => new Response('Not found', { status: 404 });

/** Solo para admins: sirve el original o el derivado de cualquier reporte, aprobado o no. */
export const GET = withAdmin(async (_req, _admin, ctx: { params: Promise<{ key: string }> }) => {
  const { key } = await ctx.params;
  if (!MEDIA_KEY_FORMAT.test(key)) return notFound();
  const [row] = await db
    .select({ id: reportMedia.id })
    .from(reportMedia)
    .where(or(eq(reportMedia.originalKey, key), eq(reportMedia.derivedKey, key)))
    .limit(1);
  if (!row) return notFound();
  const file = await getMediaStorage().get(key);
  if (!file) return notFound();
  return new Response(Buffer.from(file.bytes), {
    headers: {
      'content-type': file.mime,
      'x-content-type-options': 'nosniff',
      'cache-control': 'private, no-store',
    },
  });
});
