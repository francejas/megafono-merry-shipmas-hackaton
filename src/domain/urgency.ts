import type { Category } from './categories';

const URGENT_WINDOW_MS = 6 * 60 * 60 * 1000;

export function isUrgent(
  r: { category: Category; subtype?: string; emergency: boolean; occurredAt?: Date | null; hasPlateMatch: boolean },
  now: Date,
): boolean {
  if (r.emergency || r.hasPlateMatch || r.category === 'avistamiento') return true;
  if (r.category === 'robo' && (r.subtype === 'moto' || r.subtype === 'auto') && r.occurredAt) {
    return now.getTime() - r.occurredAt.getTime() < URGENT_WINDOW_MS;
  }
  return false;
}
