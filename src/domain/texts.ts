import { needsNoIntervene, type Category } from '@/src/domain/categories';
import type { OriginalConsent } from '@/src/db/schema';

export const NO_INTERVENE = 'No intervengas. Llamá al 911.';

/** Límites de Instagram. Viven acá porque también los usa el navegador. */
export const CAPTION_MAX = 2200;
export const CAROUSEL_MIN = 2;
export const CAROUSEL_MAX = 10;
export const MAX_HASHTAGS = 30;

/** Hashtags de una descripción, contados como los cuenta Instagram: `#` seguido de letras, números o `_`. */
export function countHashtags(caption: string): number {
  return caption.match(/#[\p{L}\p{N}_]+/gu)?.length ?? 0;
}

export type CaptionInput = {
  category: Category;
  subtype?: string;
  summary: string;
  zone?: string;
  occurredAt?: Date | string;
  originalText?: string;
  originalConsent: OriginalConsent | null;
};

const LABELS: Record<Category, string> = {
  robo: 'Robo',
  basura: 'Basura',
  pozo: 'Pozo',
  luminaria: 'Luminaria',
  vehiculo_abandonado: 'Vehículo abandonado',
  patente: 'Patente',
  objeto: 'Objeto',
  mascota: 'Mascota',
  avistamiento: 'Avistamiento de vehículo robado',
  vehiculo_descartado: 'Vehículo robado y descartado',
  actividad_sospechosa: 'Actividad sospechosa',
};

export function categoryLabel(category: Category, subtype?: string): string {
  const base = LABELS[category];
  return category === 'robo' && subtype ? `${base} (${subtype})` : base;
}

/** `dd/MM, HH:mm`. En el servidor se le pasa `env.TZ_DISPLAY`; acá no se puede leer, porque este archivo llega al navegador. */
export function formatWhen(d: Date, timeZone = 'America/Argentina/Buenos_Aires'): string {
  return new Intl.DateTimeFormat('es-AR', {
    timeZone,
    day: '2-digit',
    month: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23',
  }).format(d);
}

function whereWhen(r: CaptionInput): string {
  const when = r.occurredAt instanceof Date ? formatWhen(r.occurredAt) : r.occurredAt;
  return [r.zone, when].filter(Boolean).join(' · ');
}

export function publishesOriginal(r: Pick<CaptionInput, 'originalConsent' | 'originalText'>): boolean {
  return (
    (r.originalConsent === 'with_name' || r.originalConsent === 'without_name') &&
    !!r.originalText?.trim()
  );
}

const joinBlocks = (blocks: string[]) => blocks.filter((b) => b !== '').join('\n\n');

export function buildInstagramCaption(r: CaptionInput, reportUrl: string): string {
  const head = joinBlocks([
    [categoryLabel(r.category, r.subtype), whereWhen(r)].filter(Boolean).join('\n'),
    r.summary,
  ]);
  const noInt = needsNoIntervene(r.category) ? NO_INTERVENE : '';
  if (!publishesOriginal(r)) return joinBlocks([head, noInt]);

  const original = r.originalText!;
  const withOriginal = (text: string) => joinBlocks([head, `Mensaje original:\n"${text}"`, noInt]);
  const full = withOriginal(original);
  if (full.length <= CAPTION_MAX) return full;

  const ending = `\n…\n\nTexto completo en ${reportUrl}`;
  const room = Math.max(0, CAPTION_MAX - withOriginal('').length - ending.length);
  return withOriginal(original.slice(0, room).trimEnd()) + ending;
}

export function buildChannelText(r: CaptionInput, reportUrl: string): string {
  const lines = [categoryLabel(r.category, r.subtype)];
  const where = whereWhen(r);
  if (where) lines.push(where);
  lines.push('', r.summary, '', reportUrl);
  if (needsNoIntervene(r.category)) lines.push('', NO_INTERVENE);
  return lines.join('\n');
}
