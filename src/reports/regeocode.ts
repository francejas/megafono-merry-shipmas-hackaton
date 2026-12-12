import { and, asc, eq, isNotNull, isNull } from 'drizzle-orm';
import { db } from '@/src/db/client';
import { reports } from '@/src/db/schema';
import { notifyEvent } from '@/src/events/notify';
import { geocode as defaultGeocode, type GeocodeResult } from '@/src/geocode/geocode';

export interface RegeocodeResult {
  located: number;
  /** Ids de los reportes cuya dirección sigue sin encontrarse. */
  notFound: string[];
}

/**
 * Vuelve a geocodificar los reportes que quedaron sin coordenadas (por ejemplo, porque faltaba la clave de
 * Google y Nominatim no resuelve esquinas). Sin coordenadas un reporte no aparece en el mapa. Va de a uno:
 * Nominatim admite una consulta por segundo y la clave demo de Google, 100 por día.
 */
export async function geocodeMissingReports(
  geocode: (text: string) => Promise<GeocodeResult | null> = defaultGeocode,
): Promise<RegeocodeResult> {
  const rows = await db
    .select({ id: reports.id, addressText: reports.addressText })
    .from(reports)
    .where(and(isNull(reports.lat), isNotNull(reports.addressText)))
    .orderBy(asc(reports.createdAt));

  const result: RegeocodeResult = { located: 0, notFound: [] };
  for (const row of rows) {
    const geo = await geocode(row.addressText!);
    if (!geo) {
      result.notFound.push(row.id);
      continue;
    }
    await db.transaction(async (tx) => {
      await tx
        .update(reports)
        .set({ lat: geo.lat, lng: geo.lng, locationConfidence: geo.confidence, addressText: geo.label, updatedAt: new Date() })
        .where(eq(reports.id, row.id));
      await notifyEvent(tx, { type: 'report.updated', reportId: row.id });
    });
    result.located++;
  }
  return result;
}
