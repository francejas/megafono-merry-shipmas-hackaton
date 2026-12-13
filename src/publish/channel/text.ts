import { env } from '@/src/config/env';
import { buildChannelText, buildInstagramCaption, type CaptionInput } from '@/src/domain/texts';
import type { Report } from '@/src/db/schema';

/** Lo que `buildChannelText` y `buildInstagramCaption` piden de un reporte: sus datos y su link. */
const captionArgs = (r: Report): [CaptionInput, string] => [
  {
    category: r.category,
    subtype: r.subtype ?? undefined,
    summary: r.summary ?? '',
    zone: r.addressText ?? undefined,
    occurredAt: r.occurredAt ?? undefined,
    originalText: r.originalText ?? undefined,
    originalConsent: r.originalConsent,
  },
  `${env.PUBLIC_BASE_URL}/r/${r.id}`,
];

/** Texto del Canal de un reporte: lo usan "Copiar para Canal" y la publicación, para que siempre coincidan. */
export const channelTextForReport = (r: Report): string => buildChannelText(...captionArgs(r));

/** Descripción de Instagram que se le propone al admin. */
export const instagramCaptionForReport = (r: Report): string => buildInstagramCaption(...captionArgs(r));
