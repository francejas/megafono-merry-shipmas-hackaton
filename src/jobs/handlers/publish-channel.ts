import { and, asc, eq, isNotNull } from 'drizzle-orm';
import type { WorkHandler } from 'pg-boss';
import { env } from '@/src/config/env';
import { db } from '@/src/db/client';
import { publications, reportMedia, reports, settings, type Publication } from '@/src/db/schema';
import { notifyEvent } from '@/src/events/notify';
import { deriveReportMedia } from '@/src/jobs/handlers/derive-media';
import { getMediaStorage } from '@/src/media/storage-instance';
import { nextChannelSlot } from '@/src/publish/channel/publisher';
import { describeError } from '@/src/publish/channel/safe-error';
import { getFlag, getSetting } from '@/src/publish/channel/settings';
import { channelTextForReport } from '@/src/publish/channel/text';
import { getChannelSocket, type ChannelSender } from '@/src/publish/channel/socket';

const SEND_FAILED = 'No se pudo enviar al Canal. Revisá el Canal antes de reintentar.';
const CONNECT_WAIT_STEP_MS = 500;
const CONNECT_WAIT_TRIES = 40;

/** Último envío de este proceso: respaldo del espacio de 15-30 s si la base falla al guardarlo. */
let lastSentMemory: Date | null = null;
/** Solo para tests. */
export function resetChannelMemory(): void {
  lastSentMemory = null;
}

/** Error con un mensaje ya pensado para que lo lea el admin (el resto se reemplaza por SEND_FAILED). */
class AdminMessageError extends Error {}

export interface PublishChannelDeps {
  socket?: ChannelSender;
  /** Para tests: cómo se obtiene el socket en cada consulta (por defecto getChannelSocket()). */
  getSocket?: () => ChannelSender | undefined;
  /** Se pasa explícito (aun `undefined`) en tests; por defecto, CHANNEL_JID. */
  jid?: string | undefined;
  sleep?: (ms: number) => Promise<void>;
  now?: () => Date;
  rand?: () => number;
}

async function setState(pub: Publication, set: Partial<typeof publications.$inferInsert>): Promise<void> {
  await db.transaction(async (tx) => {
    await tx.update(publications).set(set).where(eq(publications.id, pub.id));
    await notifyEvent(tx, { type: 'publication.updated', reportId: pub.reportId, publicationId: pub.id });
  });
}

/** Primer derivado de imagen no excluido, en orden (createdAt, id); null si no hay o no se puede leer. */
async function firstDerivedImage(reportId: string): Promise<Uint8Array | null> {
  const [row] = await db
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
    .orderBy(asc(reportMedia.createdAt), asc(reportMedia.id))
    .limit(1);
  if (!row?.key) return null;
  return (await getMediaStorage().get(row.key))?.bytes ?? null;
}

/**
 * Handler de `publish-channel`. Reclama la publicación con un UPDATE atómico (`queued` -> `publishing`): si
 * dos jobs llegan con el mismo id, solo uno envía. Cualquier falla deja `failed` y NO relanza: el reintento
 * es manual desde el panel (reintentar solo podría duplicar un aviso que sí salió).
 */
export async function runPublishChannel(publicationId: string, deps: PublishChannelDeps = {}): Promise<void> {
  const now = deps.now ?? (() => new Date());
  const sleep = deps.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
  const jid = 'jid' in deps ? deps.jid : env.CHANNEL_JID;
  const getSocket = deps.socket ? () => deps.socket : (deps.getSocket ?? getChannelSocket);

  const [pub] = await db
    .update(publications)
    .set({ status: 'publishing', error: null })
    .where(and(eq(publications.id, publicationId), eq(publications.status, 'queued'), eq(publications.target, 'channel')))
    .returning();
  if (!pub) return;
  await notifyEvent(db, { type: 'publication.updated', reportId: pub.reportId, publicationId: pub.id });

  let sent: { id?: string };
  let sentAt: Date;
  try {
    if (!jid) throw new AdminMessageError('Canal no configurado');
    // Tras un reinicio del worker (o una reconexión) el socket puede no existir todavía o tardar unos segundos en
    // conectar: se espera hasta 20 s, releyendo el socket y su estado en cada vuelta (A-3).
    let socket = getSocket();
    for (let i = 0; i < CONNECT_WAIT_TRIES && socket?.status !== 'connected'; i++) {
      await sleep(CONNECT_WAIT_STEP_MS);
      socket = getSocket();
    }
    if (!socket || socket.status !== 'connected') throw new AdminMessageError('Canal desconectado');

    const [report] = await db.select().from(reports).where(eq(reports.id, pub.reportId));
    if (!report) throw new AdminMessageError('Reporte inexistente');
    const text = channelTextForReport(report);

    // Solo publica con imagen una publicación aprobada por una persona (la automática va siempre en texto).
    const withImage = pub.publishedBy !== 'auto' && report.mediaApproved && (await getFlag('channelSendImages'));
    if (withImage) {
      // Al aprobar se encolan juntos derive-media y este job: el derivado puede no existir todavía. Se genera acá
      // (es idempotente). Si falla, sale solo el texto.
      try {
        await deriveReportMedia(report.id);
      } catch (err) {
        console.error('[publish-channel] no se pudo derivar la imagen, sale solo el texto', { publicationId, error: describeError(err) });
      }
    }
    const imageBytes = withImage ? await firstDerivedImage(report.id) : null;

    // Turno entre envíos (la cola corre con concurrencia 1, así los turnos se serializan). Cuenta el último
    // envío guardado en la base y el que este proceso recuerda en memoria (por si la base falló al guardarlo).
    const last = await getSetting('channelLastSentAt');
    const stored = typeof last === 'string' && !Number.isNaN(Date.parse(last)) ? new Date(last) : null;
    const lastSentAt = stored && lastSentMemory ? new Date(Math.max(stored.getTime(), lastSentMemory.getTime())) : (stored ?? lastSentMemory);
    const t = now();
    const wait = nextChannelSlot(lastSentAt, t, deps.rand ?? Math.random).getTime() - t.getTime();
    if (wait > 0) await sleep(wait);

    sent = await socket.sendToChannel(jid, { text, ...(imageBytes ? { imageBytes } : {}) });
    sentAt = now();
    lastSentMemory = sentAt;
  } catch (err) {
    // Nunca se guarda ni se loguea el mensaje crudo: un error de la base o del almacén de credenciales puede llevar secretos.
    const message = err instanceof AdminMessageError ? err.message : SEND_FAILED;
    console.error('[publish-channel] falló', { publicationId, error: describeError(err) });
    await setState(pub, { status: 'failed', error: message });
    return;
  }

  // Ya salió: de acá en adelante un error NUNCA deja la publicación `failed` (el reintento duplicaría el aviso).
  // Queda `publishing` y la ruta de reintento la trata como "no se pudo confirmar" pasados 10 min.
  try {
    await db.transaction(async (tx) => {
      await tx
        .insert(settings)
        .values({ key: 'channelLastSentAt', value: sentAt.toISOString() })
        .onConflictDoUpdate({ target: settings.key, set: { value: sentAt.toISOString(), updatedAt: new Date() } });
      await tx
        .update(publications)
        .set({ status: 'published', externalId: sent.id ?? null, publishedAt: sentAt, error: null })
        .where(eq(publications.id, pub.id));
      await notifyEvent(tx, { type: 'publication.updated', reportId: pub.reportId, publicationId: pub.id });
    });
  } catch (err) {
    console.error('[publish-channel] salió al Canal pero no se pudo guardar el resultado', {
      publicationId,
      error: describeError(err),
    });
  }
}

export const publishChannel: WorkHandler<{ publicationId: string }, void> = async (jobs) => {
  for (const job of jobs) await runPublishChannel(job.data.publicationId);
};
