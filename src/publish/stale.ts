import { and, eq, inArray, isNotNull, lt } from 'drizzle-orm';
import { db } from '@/src/db/client';
import { publications } from '@/src/db/schema';
import { getContainerStatus } from '@/src/publish/instagram';
import { transition } from '@/src/publish/publications';
import type { Tx } from '@/src/reports/repo';

export const STALE_AFTER_MS = 20 * 60_000;
export const UNCONFIRMED_ERROR = 'No se pudo confirmar. Revisá Instagram antes de reintentar.';

export interface StaleDeps {
  now?: () => Date;
  getStatus?: (containerId: string) => Promise<string>;
}

/** Estado de cada contenedor de una publicación trabada, consultado a Meta antes de bloquear el reporte. */
export type ContainerStatuses = Map<string, string>;

/**
 * Paso 1, FUERA de toda transacción (A-2): consulta a Meta el contenedor de cada `publishing` trabada del
 * reporte. Así una llamada lenta a Meta nunca retiene el bloqueo del reporte. Un fallo cuenta como "no publicada".
 */
export async function fetchStaleContainerStatuses(reportId: string, deps: StaleDeps = {}): Promise<ContainerStatuses> {
  const now = (deps.now ?? (() => new Date()))();
  const getStatus = deps.getStatus ?? ((id: string) => getContainerStatus(id));
  const rows = await db
    .select({ containerId: publications.containerId })
    .from(publications)
    .where(
      and(
        eq(publications.reportId, reportId),
        eq(publications.target, 'instagram'),
        eq(publications.status, 'publishing'),
        isNotNull(publications.containerId),
        lt(publications.updatedAt, new Date(now.getTime() - STALE_AFTER_MS)),
      ),
    );
  const out: ContainerStatuses = new Map();
  for (const { containerId } of rows) {
    try {
      out.set(containerId!, await getStatus(containerId!));
    } catch {
      out.set(containerId!, 'UNKNOWN');
    }
  }
  return out;
}

/**
 * Paso 2, dentro de la transacción del llamador con el reporte ya bloqueado: decide si hay una publicación de
 * Instagram en curso que bloquee una nueva, releyendo las filas. Las `queued`/`publishing` de más de 20 minutos
 * ya no bloquean: antes se resuelven con los estados del paso 1. Con contenedor en PUBLISHED pasan a
 * `published`; el resto, a `failed`. Una `publishing` trabada que el paso 1 no consultó (se trabó en el medio)
 * sigue bloqueando: la resuelve el próximo intento. Sin red acá adentro.
 */
export async function hasLiveInstagramPublication(
  tx: Tx,
  reportId: string,
  statuses: ContainerStatuses,
  deps: Pick<StaleDeps, 'now'> = {},
): Promise<boolean> {
  const now = deps.now?.() ?? new Date();
  const rows = await tx
    .select()
    .from(publications)
    .where(
      and(
        eq(publications.reportId, reportId),
        eq(publications.target, 'instagram'),
        inArray(publications.status, ['queued', 'publishing']),
      ),
    );
  // Se vuelve a pedir al escribir: si el trabajo avanzó después de la lectura, la fila no está trabada.
  const stale = lt(publications.updatedAt, new Date(now.getTime() - STALE_AFTER_MS));
  let blocked = false;
  for (const p of rows) {
    const container = p.status === 'publishing' ? p.containerId : null;
    if (container && !statuses.has(container)) {
      blocked = true;
      continue;
    }
    const published = container && statuses.get(container) === 'PUBLISHED';
    const closed = published
      ? await transition(tx, p.id, [p.status], 'published', { publishedAt: now }, stale)
      : await transition(tx, p.id, [p.status], 'failed', { error: UNCONFIRMED_ERROR }, stale);
    if (!closed) blocked = true;
  }
  return blocked;
}
