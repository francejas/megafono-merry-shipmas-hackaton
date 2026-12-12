import { and, eq } from 'drizzle-orm';
import { db } from '@/src/db/client';
import { reportMedia, reports } from '@/src/db/schema';
import { publicMediaCondition } from '@/src/reports/public';
import { MEDIA_KEY_FORMAT } from '@/src/media/keys';
import { getMediaStorage } from '@/src/media/storage-instance';

// Mismo 404 para "no existe" y "no está permitido": no filtra existencia.
const notFound = () => new Response('Not found', { status: 404 });

/** Sirve solo derivados de contenido aprobado. Los originales nunca salen por acá. */
export async function GET(_req: Request, ctx: { params: Promise<{ key: string }> }) {
  const { key } = await ctx.params;
  if (!MEDIA_KEY_FORMAT.test(key)) return notFound();

  const [row] = await db
    .select({ id: reportMedia.id })
    .from(reportMedia)
    .innerJoin(reports, eq(reports.id, reportMedia.reportId))
    .where(and(eq(reportMedia.derivedKey, key), publicMediaCondition()))
    .limit(1);
  if (!row) return notFound();

  const file = await getMediaStorage().get(key);
  if (!file) return notFound();

  return new Response(Buffer.from(file.bytes), {
    headers: {
      'content-type': file.mime,
      'x-content-type-options': 'nosniff',
      'cache-control': 'public, max-age=60',
    },
  });
}
