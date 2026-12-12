import { and, eq, inArray, isNotNull, isNull, ne } from 'drizzle-orm';
import { db } from '@/src/db/client';
import { reports, type PlateMatchKind, type Report } from '@/src/db/schema';
import { plateDistance } from '@/src/domain/plates';

export interface PlateCandidate {
  theft: Report;
  kind: PlateMatchKind;
}

/**
 * Busca robos activos (visible/held/approved, sin resolver) cuya patente coincide (exacta) o difiere
 * en un carácter (posible) con la del reporte. Un reporte de robo no busca: los duplicados son del plan 2.
 * Se saltean los robos del mismo contacto.
 */
export async function findMatches(report: Report): Promise<PlateCandidate[]> {
  if (!report.plateNormalized || report.category === 'robo') return [];
  const thefts = await db
    .select()
    .from(reports)
    .where(
      and(
        eq(reports.category, 'robo'),
        inArray(reports.status, ['visible', 'held', 'approved']),
        isNull(reports.resolvedAt),
        isNotNull(reports.plateNormalized),
        ne(reports.contactId, report.contactId),
      ),
    );
  const out: PlateCandidate[] = [];
  for (const theft of thefts) {
    const d = plateDistance(report.plateNormalized, theft.plateNormalized!);
    if (d === 0) out.push({ theft, kind: 'exact' });
    else if (d === 1) out.push({ theft, kind: 'possible' });
  }
  return out;
}
