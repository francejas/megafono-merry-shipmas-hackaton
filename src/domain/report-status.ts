import type { Report, ReportStatus } from '@/src/db/schema';

/** Esperan la revisión de un admin. */
export const PENDING_STATUSES = ['visible', 'held'] as const;
/** Todavía no resueltos, ocultos ni unidos a otro. Un `held` ya resuelto sigue acá: se distingue por `resolvedAt`. */
export const ACTIVE_STATUSES = ['visible', 'held', 'approved'] as const;
/** Los únicos que se muestran al público. */
export const PUBLIC_STATUSES = ['visible', 'approved', 'resolved'] as const;
/** Un `resolved` puede no haber pasado por "Aprobar": para publicar fotos u original hay que mirar además `mediaApproved` o `approvedAt`. */
export const APPROVED_OR_RESOLVED = ['approved', 'resolved'] as const;
/** Un robo que la consulta de patente cuenta como vigente: nunca `held` (delicado) ni `resolved` (R27). */
export const PLATE_QUERY_STATUSES = ['visible', 'approved'] as const;

export type PublicStatus = (typeof PUBLIC_STATUSES)[number];

/** Si un admin ya revisó el reporte. No alcanza para mostrar sus fotos: eso depende siempre de `mediaApproved`. */
export const isReviewed = (r: Pick<Report, 'status' | 'mediaApproved'>): boolean =>
  r.status === 'approved' || (r.status === 'resolved' && r.mediaApproved);

/** Estado al aprobar, o null si no se puede. Lo que el vecino ya dio por resuelto no vuelve a estar vigente (R25). */
export function statusOnApprove(r: Pick<Report, 'status' | 'resolvedAt'>): ReportStatus | null {
  if (r.status === 'hidden' || r.status === 'merged') return null;
  return r.status === 'resolved' || r.resolvedAt ? 'resolved' : 'approved';
}

/**
 * Cambios al resolver. Un `held` (delicado) no pasa a `resolved`, que es público: queda `held` con `resolvedAt`,
 * en la cola del admin y fuera del mapa. Si después el admin lo aprueba, pasa a `resolved` (R25).
 */
export const resolvePatch = (status: ReportStatus, now: Date) =>
  status === 'held' ? { resolvedAt: now } : { status: 'resolved' as const, resolvedAt: now };

/** Sale al Canal sin aprobación (si el interruptor está prendido): robo de moto o auto, urgente, con patente y sin nada sensible. */
export const qualifiesForAutoPublish = (
  r: Pick<Report, 'category' | 'subtype' | 'urgent' | 'plateNormalized' | 'sensitiveReasons' | 'status'>,
): boolean =>
  r.category === 'robo' &&
  (r.subtype === 'moto' || r.subtype === 'auto') &&
  r.urgent &&
  !!r.plateNormalized &&
  r.sensitiveReasons.length === 0 &&
  r.status !== 'held';
