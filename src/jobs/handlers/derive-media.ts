import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { and, asc, eq, isNull } from 'drizzle-orm';
import type { WorkHandler } from 'pg-boss';
import { db } from '@/src/db/client';
import { reportMedia } from '@/src/db/schema';
import { describeError } from '@/src/errors';
import { newMediaKey } from '@/src/media/storage';
import { getMediaStorage } from '@/src/media/storage-instance';
import { watermarkImage } from '@/src/media/watermark';
import { getWatermarkSettings } from '@/src/media/watermark-settings';

/**
 * Genera el derivado con marca de agua de cada imagen no excluida que aún no lo tiene.
 * Idempotente. Video y audio se saltean (el video llega en el plan 2).
 */
export async function deriveReportMedia(reportId: string): Promise<void> {
  const rows = await db
    .select()
    .from(reportMedia)
    .where(
      and(
        eq(reportMedia.reportId, reportId),
        eq(reportMedia.kind, 'image'),
        eq(reportMedia.excluded, false),
        isNull(reportMedia.derivedKey),
      ),
    )
    .orderBy(asc(reportMedia.createdAt), asc(reportMedia.id));
  if (rows.length === 0) return;

  const storage = getMediaStorage();
  const [opts, logo] = await Promise.all([
    getWatermarkSettings(),
    readFile(path.join(process.cwd(), 'public', 'watermark.png')),
  ]);

  let failed = 0;
  for (const row of rows) {
    try {
      const original = await storage.get(row.originalKey);
      if (!original) {
        console.error(`derive-media: falta el original (report ${reportId}, media ${row.id}), se saltea`);
        continue;
      }
      const bytes = await watermarkImage(original.bytes, new Uint8Array(logo), opts);
      const key = newMediaKey('image/jpeg');
      await storage.put(key, bytes, 'image/jpeg');
      // Condicional: si otro worker ganó la carrera, no se pisa su clave.
      await db
        .update(reportMedia)
        .set({ derivedKey: key })
        .where(and(eq(reportMedia.id, row.id), isNull(reportMedia.derivedKey)));
    } catch (err) {
      failed++;
      console.error(`derive-media: falló (report ${reportId}, media ${row.id})`, describeError(err));
    }
  }
  // Un archivo malo no frena a los demás; el error final hace que pg-boss reintente (idempotente).
  if (failed > 0) throw new Error(`derive-media: ${failed} archivo(s) fallaron en el reporte ${reportId}`);
}

export const deriveMedia: WorkHandler<{ reportId: string }, void> = async (jobs) => {
  for (const job of jobs) await deriveReportMedia(job.data.reportId);
};
