import { and, eq, inArray } from 'drizzle-orm';
import { z } from 'zod';
import { db } from '@/src/db/client';
import { reportMedia, reports, type Report } from '@/src/db/schema';
import { notifyEvent } from '@/src/events/notify';
import { ReportNotFoundError } from '@/src/reports/approve';

/** Cuerpo del PATCH del admin. Estricto: campos desconocidos y body vacío son inválidos. */
export const updateReportSchema = z
  .strictObject({
    summary: z.string().trim().min(1).max(500),
    originalText: z.string().max(4000),
    excludeMediaIds: z.array(z.uuid()).max(100),
    includeMediaIds: z.array(z.uuid()).max(100),
  })
  .partial()
  .refine((v) => Object.values(v).some((x) => x !== undefined), { message: 'sin campos' });

export type UpdateReportInput = z.infer<typeof updateReportSchema>;

export class MediaNotInReportError extends Error {
  constructor() {
    super('media_not_in_report');
    this.name = 'MediaNotInReportError';
  }
}

/** Aplica la edición del admin tal cual (sin stripName: es su decisión). Todo o nada. */
export async function updateReport(reportId: string, input: UpdateReportInput): Promise<Report> {
  return db.transaction(async (tx) => {
    const [report] = await tx.select().from(reports).where(eq(reports.id, reportId)).for('update');
    if (!report) throw new ReportNotFoundError();

    const exclude = [...new Set(input.excludeMediaIds ?? [])];
    const include = [...new Set(input.includeMediaIds ?? [])];
    const wanted = [...new Set([...exclude, ...include])];
    if (wanted.length) {
      const owned = await tx
        .select({ id: reportMedia.id })
        .from(reportMedia)
        .where(and(eq(reportMedia.reportId, reportId), inArray(reportMedia.id, wanted)));
      if (owned.length !== wanted.length) throw new MediaNotInReportError();
    }
    if (exclude.length) await tx.update(reportMedia).set({ excluded: true }).where(inArray(reportMedia.id, exclude));
    // Si un id viene en ambas listas, gana "incluir".
    if (include.length) await tx.update(reportMedia).set({ excluded: false }).where(inArray(reportMedia.id, include));

    const set: Partial<typeof reports.$inferInsert> = {};
    if (input.summary !== undefined) set.summary = input.summary;
    if (input.originalText !== undefined) set.originalText = input.originalText;
    const [updated] = Object.keys(set).length
      ? await tx.update(reports).set(set).where(eq(reports.id, reportId)).returning()
      : [report];
    await notifyEvent(tx, { type: 'report.updated', reportId });
    return updated!;
  });
}
