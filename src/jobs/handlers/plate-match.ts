import { and, eq } from 'drizzle-orm';
import type { WorkHandler } from 'pg-boss';
import { copy } from '@/src/bot/copy';
import { env } from '@/src/config/env';
import { db } from '@/src/db/client';
import { plateMatches, reports, type Report } from '@/src/db/schema';
import { notifyEvent } from '@/src/events/notify';
import { QUEUES } from '@/src/jobs/boss';
import { enqueueAfterCommit } from '@/src/jobs/enqueue';
import { notifyNeighbor, type NotifyNeighborDeps } from '@/src/reports/notify-neighbor';
import { findMatches } from '@/src/reports/plate-match';

/** `dd/MM HH:mm` en la zona horaria de visualización. */
function formatWhen(d: Date): string {
  const p = Object.fromEntries(
    new Intl.DateTimeFormat('es-AR', {
      timeZone: env.TZ_DISPLAY,
      day: '2-digit',
      month: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      hourCycle: 'h23',
    })
      .formatToParts(d)
      .map((x) => [x.type, x.value]),
  );
  return `${p.day}/${p.month} ${p.hour}:${p.minute}`;
}

function notifyOwner(theft: Report, sighting: Report, deps: NotifyNeighborDeps): Promise<boolean> {
  const zone = sighting.addressText ?? 'Mar del Plata';
  const when = formatWhen(sighting.occurredAt ?? sighting.createdAt);
  return notifyNeighbor(theft.id, copy.plateMatchNotice(zone, when), deps, { name: 'vehiculo_visto', params: [zone, when] });
}

/**
 * Cruza el reporte con los robos vigentes. Para avistamientos, descartados y abandonados también manda el
 * único push del reporte (R31): uno de coincidencia (cuyo "Aprobar" aprueba ESTE reporte, la alerta que va al
 * Canal) si hay coincidencia exacta, o el push urgente normal si no la hay. Los robos no buscan ni pushean acá.
 */
export async function handlePlateMatch(reportId: string, deps: NotifyNeighborDeps = {}): Promise<void> {
  const [report] = await db.select().from(reports).where(eq(reports.id, reportId));
  if (!report || report.category === 'robo') return;
  const candidates = await findMatches(report);
  const exact = candidates.filter((c) => c.kind === 'exact');
  if (exact.length === 0 && report.urgent) {
    await enqueueAfterCommit([{ queue: QUEUES.sendPush, data: { kind: 'urgent', reportId: report.id } }]);
  }
  if (candidates.length === 0) return;

  await db.transaction(async (tx) => {
    for (const { theft, kind } of candidates) {
      await tx
        .insert(plateMatches)
        .values({ theftReportId: theft.id, sightingReportId: report.id, kind })
        .onConflictDoNothing();
      if (kind === 'exact') {
        await tx.update(reports).set({ urgent: true }).where(eq(reports.id, theft.id));
        await tx.update(reports).set({ urgent: true }).where(eq(reports.id, report.id));
        await notifyEvent(tx, { type: 'report.updated', reportId: theft.id });
        await notifyEvent(tx, { type: 'report.updated', reportId: report.id });
      }
    }
  });

  // Coincidencias exactas que todavía no se avisaron (un reintento no repite el push ni el aviso).
  const pending: { theft: Report; matchId: string }[] = [];
  for (const { theft } of exact) {
    const [match] = await db
      .select()
      .from(plateMatches)
      .where(and(eq(plateMatches.theftReportId, theft.id), eq(plateMatches.sightingReportId, report.id)));
    if (match && !match.notifiedAt) pending.push({ theft, matchId: match.id });
  }
  if (pending.length === 0) return;
  // Un solo push aunque la patente coincida con más de un robo.
  const data = { kind: 'plate_match', theftReportId: pending[0]!.theft.id, sightingReportId: report.id };
  await enqueueAfterCommit([{ queue: QUEUES.sendPush, data }]);
  for (const { theft, matchId } of pending) {
    if (await notifyOwner(theft, report, deps)) {
      await db.update(plateMatches).set({ notifiedAt: new Date() }).where(eq(plateMatches.id, matchId));
    }
  }
}

export const plateMatch: WorkHandler<{ reportId: string }, void> = async (jobs) => {
  for (const job of jobs) await handlePlateMatch(job.data.reportId);
};
