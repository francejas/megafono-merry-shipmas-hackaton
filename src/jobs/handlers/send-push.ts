import { eq } from 'drizzle-orm';
import type { WorkHandler } from 'pg-boss';
import { db } from '@/src/db/client';
import { reports } from '@/src/db/schema';
import { categoryLabel } from '@/src/domain/texts';
import type { Category } from '@/src/domain/categories';
import { sendPushToAdmins, type PushDeps, type PushPayload } from '@/src/push/push';

export type SendPushJob =
  | { kind: 'urgent'; reportId: string }
  | { kind: 'handoff'; conversationId: string }
  | { kind: 'plate_match'; theftReportId: string; sightingReportId: string };

const BODY_MAX = 120;

function truncate(s: string, max: number): string {
  return s.length <= max ? s : `${s.slice(0, max - 1)}…`;
}

async function buildPayload(job: SendPushJob): Promise<PushPayload | null> {
  if (job.kind === 'handoff') {
    return { title: 'Un vecino quiere hablar con un admin', body: 'Abrí el panel para responder', url: '/admin', urgent: false };
  }
  if (job.kind === 'urgent') {
    const [r] = await db.select().from(reports).where(eq(reports.id, job.reportId));
    if (!r) return null;
    return {
      title: `URGENTE: ${categoryLabel(r.category as Category, r.subtype ?? undefined)}`,
      body: truncate(r.summary ?? '', BODY_MAX),
      url: `/admin/reports/${r.id}`,
      urgent: true,
      reportId: r.id,
    };
  }
  const [theft] = await db.select().from(reports).where(eq(reports.id, job.theftReportId));
  const [sighting] = await db.select().from(reports).where(eq(reports.id, job.sightingReportId));
  if (!theft || !sighting) return null;
  const zone = sighting.addressText ?? 'Mar del Plata';
  // R31: el push lleva al reporte nuevo (el avistamiento): su "Aprobar" publica esa alerta en el Canal.
  const label = categoryLabel(sighting.category as Category, sighting.subtype ?? undefined);
  return {
    title: `URGENTE: Coincidencia de patente ${theft.plateNormalized ?? ''}`.trim(),
    body: truncate(`${label} en ${zone}. Coincide con un robo reportado.`, BODY_MAX),
    url: `/admin/reports/${sighting.id}`,
    urgent: true,
    reportId: sighting.id,
  };
}

export async function handleSendPush(job: SendPushJob, deps: PushDeps = {}): Promise<void> {
  const payload = await buildPayload(job);
  if (payload) await sendPushToAdmins(payload, deps);
}

export const sendPush: WorkHandler<SendPushJob, void> = async (jobs) => {
  for (const job of jobs) await handleSendPush(job.data);
};
