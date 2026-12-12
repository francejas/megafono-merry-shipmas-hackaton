import { env } from '@/src/config/env';
import type { Category } from '@/src/domain/categories';
import { buildChannelText } from '@/src/domain/texts';
import type { Report } from '@/src/db/schema';

/** Texto del Canal de un reporte: lo usan "Copiar para Canal" y la publicación, para que siempre coincidan. */
export function channelTextForReport(
  r: Pick<Report, 'id' | 'category' | 'subtype' | 'summary' | 'addressText' | 'occurredAt' | 'originalConsent'>,
): string {
  return buildChannelText(
    {
      category: r.category as Category,
      subtype: r.subtype ?? undefined,
      summary: r.summary ?? '',
      zone: r.addressText ?? undefined,
      occurredAt: r.occurredAt ?? undefined,
      originalConsent: r.originalConsent,
      hashtags: [],
    },
    `${env.PUBLIC_BASE_URL}/r/${r.id}`,
  );
}
