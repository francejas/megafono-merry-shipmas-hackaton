import { categoryLabel } from '@/src/domain/texts';
import { CATEGORIES, type Category } from '@/src/domain/categories';

/** Tiempo relativo en es-AR ("hace 5 minutos"). */
export function relativeTime(date: Date, now: Date = new Date()): string {
  const diffSec = Math.round((date.getTime() - now.getTime()) / 1000);
  const rtf = new Intl.RelativeTimeFormat('es-AR', { numeric: 'auto' });
  const abs = Math.abs(diffSec);
  if (abs < 60) return 'hace instantes';
  if (abs < 3600) return rtf.format(Math.round(diffSec / 60), 'minute');
  if (abs < 86400) return rtf.format(Math.round(diffSec / 3600), 'hour');
  return rtf.format(Math.round(diffSec / 86400), 'day');
}

export function labelOf(category: string, subtype: string | null): string {
  return (CATEGORIES as readonly string[]).includes(category)
    ? categoryLabel(category as Category, subtype ?? undefined)
    : category;
}
