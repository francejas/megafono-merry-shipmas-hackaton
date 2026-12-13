import { and, asc, eq, isNotNull } from 'drizzle-orm';
import type { WorkHandler } from 'pg-boss';
import { copy } from '@/src/bot/copy';
import { env } from '@/src/config/env';
import { db } from '@/src/db/client';
import { publications, reportMedia, type Publication } from '@/src/db/schema';
import { notifyEvent } from '@/src/events/notify';
import { INSTAGRAM_QUEUE_OPTIONS } from '@/src/jobs/boss';
import { deriveReportMedia } from '@/src/jobs/handlers/derive-media';
import {
  CAROUSEL_MAX,
  InstagramError,
  getContainerStatus,
  getPermalink,
  isTransientInstagram,
  publishToInstagram,
  type InstagramDeps,
  type InstagramFormat,
} from '@/src/publish/instagram';
import { describeError } from '@/src/errors';
import { UNCONFIRMED_ERROR } from '@/src/publish/stale';
import { notifyNeighbor, type NotifyNeighborDeps } from '@/src/reports/notify-neighbor';
import { isTransient } from '@/src/reports/runner';

const ERROR_MAX = 500;
/** Lo que ve el admin ante un error que no es de la Graph API (base, imágenes, bug): nunca el mensaje crudo. */
export const INSTAGRAM_INTERNAL_ERROR = 'No se pudo publicar en Instagram por un error interno. Probá de nuevo en un rato.';

export type PublishInstagramDeps = InstagramDeps & NotifyNeighborDeps;

/** Selección de imágenes según el formato: post e historia, la primera; carrusel, las primeras 10. */
export function pickImageKeys(format: InstagramFormat, keys: string[]): string[] {
  return format === 'carousel' ? keys.slice(0, CAROUSEL_MAX) : keys.slice(0, 1);
}

async function setState(pub: Publication, set: Partial<typeof publications.$inferInsert>): Promise<void> {
  await db.transaction(async (tx) => {
    await tx.update(publications).set(set).where(eq(publications.id, pub.id));
    await notifyEvent(tx, { type: 'publication.updated', reportId: pub.reportId, publicationId: pub.id });
  });
}

async function markPublished(pub: Publication, mediaId: string | null, deps: PublishInstagramDeps): Promise<void> {
  // Primero el id del media, solo: si lo que sigue falla, la recuperación del reintento ya lo tiene.
  if (mediaId) await db.update(publications).set({ externalId: mediaId }).where(eq(publications.id, pub.id));
  let permalink: string | undefined;
  if (mediaId) {
    try {
      permalink = await getPermalink(mediaId, deps);
    } catch (err) {
      // El post ya está publicado: sin permalink se sigue igual.
      console.error('[publish-instagram] no se pudo leer el permalink', { publicationId: pub.id, error: describeError(err) });
    }
  }
  await setState(pub, {
    status: 'published',
    externalId: mediaId,
    permalink: permalink ?? null,
    publishedAt: (deps.now ?? (() => new Date()))(),
    error: null,
  });
  if (permalink) await notifyNeighbor(pub.reportId, copy.publishedInstagram(permalink), deps);
}

/**
 * Handler de `publish-instagram`. Idempotente ante reintentos de pg-boss: una publicación `published` no
 * se toca, y una `publishing` con contenedor guardado retoma desde él (o la cierra si Meta ya la publicó).
 * Un error de Graph la deja `failed` (el admin reintenta con una nueva). Los transitorios se relanzan, salvo
 * en el último intento: ahí queda `failed` con aviso de verificar en Instagram (puede haberse publicado).
 * Todo lo posterior a `media_publish` queda fuera del try: un error ahí NUNCA marca `failed` una publicación
 * que sí salió; se propaga y el reintento la cierra por la rama del contenedor PUBLISHED.
 */
export async function runPublishInstagram(
  publicationId: string,
  deps: PublishInstagramDeps & { lastAttempt?: boolean } = {},
): Promise<void> {
  const [pub] = await db.select().from(publications).where(eq(publications.id, publicationId));
  if (!pub || pub.target !== 'instagram' || pub.status === 'published' || pub.status === 'failed') return;
  const format = pub.format as InstagramFormat;

  let mediaId: string | null;
  try {
    if (pub.status === 'queued') await setState(pub, { status: 'publishing', error: null });

    if (pub.containerId && (await getContainerStatus(pub.containerId, deps)) === 'PUBLISHED') {
      // Meta ya lo publicó en un intento anterior.
      mediaId = pub.externalId;
    } else {
      // El admin puede publicar justo después de aprobar, con los derivados todavía pendientes.
      await deriveReportMedia(pub.reportId);
      const rows = await db
        .select({ key: reportMedia.derivedKey })
        .from(reportMedia)
        .where(
          and(
            eq(reportMedia.reportId, pub.reportId),
            eq(reportMedia.kind, 'image'),
            eq(reportMedia.excluded, false),
            isNotNull(reportMedia.derivedKey),
          ),
        )
        .orderBy(asc(reportMedia.createdAt), asc(reportMedia.id));
      const keys = pickImageKeys(format, rows.map((r) => r.key!));
      if (keys.length === 0) throw new InstagramError('El reporte no tiene imágenes con marca de agua para publicar');

      ({ mediaId } = await publishToInstagram(
        {
          format,
          imageUrls: keys.map((k) => `${env.MEDIA_PUBLIC_BASE_URL}/media/${k}`),
          caption: pub.caption ?? '',
          resumeContainerId: pub.containerId ?? undefined,
        },
        {
          ...deps,
          onContainer: async (containerId) => {
            await db.update(publications).set({ containerId }).where(eq(publications.id, pub.id));
          },
        },
      ));
    }
  } catch (err) {
    if (isTransientInstagram(err) || isTransient(err)) {
      if (!deps.lastAttempt) throw err;
      console.error('[publish-instagram] error transitorio en el último intento', { publicationId, error: describeError(err) });
      await setState(pub, { status: 'failed', error: UNCONFIRMED_ERROR });
      return;
    }
    // Solo el mensaje de Meta (InstagramError, sin el token) llega al panel. Cualquier otro error puede traer
    // SQL y parámetros (Drizzle) o rutas internas: se guarda un texto fijo y se loguea solo un resumen (A-6).
    const isGraph = err instanceof InstagramError;
    const message = isGraph ? err.message.slice(0, ERROR_MAX) : INSTAGRAM_INTERNAL_ERROR;
    console.error('[publish-instagram] falló', { publicationId, error: isGraph ? message : describeError(err) });
    await setState(pub, { status: 'failed', error: message });
    return;
  }
  await markPublished(pub, mediaId, deps);
}

export const publishInstagram: WorkHandler<{ publicationId: string }, void> = async (jobs) => {
  for (const job of jobs) {
    await runPublishInstagram(job.data.publicationId, {
      lastAttempt: job.retryCount >= INSTAGRAM_QUEUE_OPTIONS.retryLimit,
    });
  }
};
