import { and, asc, eq, inArray, isNotNull, type SQL } from 'drizzle-orm';
import { db } from '@/src/db/client';
import { publications, reportMedia, type Publication, type PublicationStatus } from '@/src/db/schema';
import { notifyEvent } from '@/src/events/notify';

/** Lo que salió se anota siempre, esté como esté la fila: si ya se había reencolado, así no sale de nuevo. */
export const ANY_STATUS: PublicationStatus[] = ['queued', 'publishing', 'published', 'failed'];

/**
 * El único lugar que cambia el estado de una publicación, y avisa al panel. Devuelve null, sin tocar nada, si la
 * fila ya no estaba en `from` (o no cumple `extra`): otro proceso la cambió antes.
 */
export async function transition(
  ex: Pick<typeof db, 'update' | 'execute'>,
  id: string,
  from: PublicationStatus[],
  to: PublicationStatus,
  set: Partial<typeof publications.$inferInsert> = {},
  extra?: SQL,
): Promise<Publication | null> {
  const [pub] = await ex
    .update(publications)
    .set({ error: null, ...set, status: to })
    .where(and(eq(publications.id, id), inArray(publications.status, from), extra))
    .returning();
  if (!pub) return null;
  await notifyEvent(ex, { type: 'publication.updated', reportId: pub.reportId, publicationId: id });
  return pub;
}

/** Claves de las imágenes con marca de agua no excluidas, en orden (createdAt, id). */
export async function derivedImageKeys(reportId: string): Promise<string[]> {
  const rows = await db
    .select({ key: reportMedia.derivedKey })
    .from(reportMedia)
    .where(
      and(
        eq(reportMedia.reportId, reportId),
        eq(reportMedia.kind, 'image'),
        eq(reportMedia.excluded, false),
        isNotNull(reportMedia.derivedKey),
      ),
    )
    .orderBy(asc(reportMedia.createdAt), asc(reportMedia.id));
  return rows.map((r) => r.key!);
}
