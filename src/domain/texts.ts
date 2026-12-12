import { needsNoIntervene, type Category } from '@/src/domain/categories';
import type { OriginalConsent } from '@/src/db/schema';

export const NO_INTERVENE = 'No intervengas. Llamá al 911.';

export const CAPTION_LIMIT = 2200;
export const MAX_HASHTAGS = 30;

/** Hashtags de una descripción, contados como los cuenta Instagram: `#` seguido de letras, números o `_`. */
export function countHashtags(caption: string): number {
  return caption.match(/#[\p{L}\p{N}_]+/gu)?.length ?? 0;
}
const MIN_ORIGINAL_ROOM = 200;

export type CaptionInput = {
  category: Category;
  subtype?: string;
  summary: string;
  zone?: string;
  occurredAt?: Date | string;
  originalText?: string;
  originalConsent: OriginalConsent | null;
  hashtags: string[];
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

function formatWhen(d: Date | string | undefined): string | undefined {
  if (d === undefined) return undefined;
  if (typeof d === 'string') return d;
  return new Intl.DateTimeFormat('es-AR', {
    timeZone: 'America/Argentina/Buenos_Aires',
    day: '2-digit',
    month: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  }).format(d);
}

function whereWhen(r: CaptionInput): string | undefined {
  const parts = [r.zone, formatWhen(r.occurredAt)].filter((p): p is string => !!p);
  return parts.length ? parts.join(' · ') : undefined;
}

function cleanHashtags(tags: string[]): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const raw of tags) {
    const t = raw.trim();
    if (!t || t === '#') continue;
    const tag = t.startsWith('#') ? t : `#${t}`;
    if (seen.has(tag)) continue;
    seen.add(tag);
    out.push(tag);
    if (out.length >= MAX_HASHTAGS) break;
  }
  return out;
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
  const tags = cleanHashtags(r.hashtags).join(' ');
  const noInt = needsNoIntervene(r.category) ? NO_INTERVENE : '';
  const original = publishesOriginal(r) ? r.originalText! : null;

  const full = joinBlocks([
    head,
    original === null ? '' : `Mensaje original:\n"${original}"`,
    tags,
    noInt,
  ]);
  if (full.length <= CAPTION_LIMIT || original === null) return full;

  const ending = `…\n\nTexto completo en ${reportUrl}`;
  const build = (cut: string, withTags: boolean) =>
    joinBlocks([head, `Mensaje original:\n"${cut}"`, withTags ? tags : '', noInt]) +
    '\n' +
    ending;
  const room = (withTags: boolean) => CAPTION_LIMIT - build('', withTags).length;

  let withTags = tags.length > 0;
  if (withTags && room(true) < MIN_ORIGINAL_ROOM) withTags = false;
  const available = Math.max(0, room(withTags));
  return build(original.slice(0, available).trimEnd(), withTags);
}

export function buildChannelText(r: CaptionInput, reportUrl: string): string {
  const lines = [categoryLabel(r.category, r.subtype)];
  const where = whereWhen(r);
  if (where) lines.push(where);
  lines.push('', r.summary, '', reportUrl);
  if (needsNoIntervene(r.category)) lines.push('', NO_INTERVENE);
  return lines.join('\n');
}
