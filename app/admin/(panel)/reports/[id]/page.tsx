import { asc, desc, eq, or } from 'drizzle-orm';
import Link from 'next/link';
import { notFound } from 'next/navigation';
import { Suspense } from 'react';
import { z } from 'zod';
import { getAdminContext } from '@/src/auth/guards';
import { env } from '@/src/config/env';
import { db } from '@/src/db/client';
import { contacts, plateMatches, publications, reportMedia, reports, type OriginalConsent } from '@/src/db/schema';
import type { Category } from '@/src/domain/categories';
import { channelTextForReport } from '@/src/publish/channel/text';
import { buildInstagramCaption } from '@/src/domain/texts';
import { canRetryChannel } from '@/src/reports/approve';
import { labelOf, relativeTime } from '@/src/reports/format';
import { LiveRefresh } from '../../live-refresh';
import { RetryInstagramButton } from './instagram-sheet';
import { ReportWorkbench } from './report-workbench';

const CONSENT: Record<OriginalConsent, string> = {
  with_name: 'con nombre',
  without_name: 'sin nombre',
  no: 'no autorizó publicarlo',
};
const PUB_STATUS = { queued: 'En cola', publishing: 'Publicando', published: 'Publicado', failed: 'Falló' } as const;
const STATUS_LABEL = {
  visible: 'Visible',
  held: 'Retenido',
  approved: 'Aprobado',
  resolved: 'Resuelto',
  hidden: 'Oculto',
  merged: 'Unido a otro',
} as const;

const dateFmt = new Intl.DateTimeFormat('es-AR', {
  timeZone: env.TZ_DISPLAY,
  day: '2-digit',
  month: '2-digit',
  hour: '2-digit',
  minute: '2-digit',
  hourCycle: 'h23',
});

function Section({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <section className="rounded-xl border border-[var(--sal)] bg-white p-4">
      <h2 className="text-sm font-bold">{title}</h2>
      <div className="mt-2 text-sm">{children}</div>
    </section>
  );
}

async function ReportContent({ params }: { params: PageProps<'/admin/reports/[id]'>['params'] }) {
  await getAdminContext();
  const parsed = z.uuid().safeParse((await params).id);
  if (!parsed.success) notFound();
  const id = parsed.data;

  const [report] = await db.select().from(reports).where(eq(reports.id, id));
  if (!report) notFound();
  const [contact] = await db.select().from(contacts).where(eq(contacts.id, report.contactId));
  const media = await db.select().from(reportMedia).where(eq(reportMedia.reportId, id)).orderBy(asc(reportMedia.createdAt), asc(reportMedia.id));
  const pubs = await db.select().from(publications).where(eq(publications.reportId, id)).orderBy(desc(publications.createdAt));
  const matches = await db
    .select()
    .from(plateMatches)
    .where(or(eq(plateMatches.theftReportId, id), eq(plateMatches.sightingReportId, id)));

  const category = report.category as Category;
  // "Copiar para Canal" está siempre disponible: goesToChannel solo decide la publicación automática al aprobar.
  const channelText = channelTextForReport(report);
  const instagramCaption = buildInstagramCaption(
    {
      category,
      subtype: report.subtype ?? undefined,
      summary: report.summary ?? '',
      zone: report.addressText ?? undefined,
      occurredAt: report.occurredAt ?? undefined,
      originalText: report.originalText ?? undefined,
      originalConsent: report.originalConsent,
      hashtags: [],
    },
    `${env.PUBLIC_BASE_URL}/r/${id}`,
  );
  const lastInstagram = pubs.find((p) => p.target === 'instagram');
  const lastChannel = pubs.find((p) => p.target === 'channel');
  const phoneDigits = contact?.phone?.replace(/\D/g, '');

  return (
    <main className="flex flex-1 flex-col">
      <div className="bg-[var(--mar-2)] px-4 pb-4 pt-3 text-[var(--espuma)]">
        <Link href="/admin" className="inline-flex h-11 items-center text-sm font-semibold underline underline-offset-2">
          ← Volver a la cola
        </Link>
        <h1 className="mt-1 text-xl font-bold">{labelOf(report.category, report.subtype)}</h1>
        <p className="mt-1 text-sm text-[var(--sal)]">
          {STATUS_LABEL[report.status]}
          {report.urgent ? ' · Urgente' : ''} · {relativeTime(report.createdAt)}
          {report.addressText ? ` · ${report.addressText}` : ''}
        </p>
        {report.status === 'held' && report.sensitiveReasons.length > 0 && (
          <p className="mt-2 rounded-md bg-[var(--alerta)] px-2 py-1 text-sm font-semibold text-white">
            Retenido: {report.sensitiveReasons.join(', ')}
          </p>
        )}
        {report.resolvedAt && report.status !== 'resolved' && (
          <p className="mt-2 rounded-md bg-[var(--espuma)] px-2 py-1 text-sm font-semibold text-[var(--mar-2)]">
            El vecino avisó que se resolvió. Si lo aprobás, queda como resuelto y no sale al Canal.
          </p>
        )}
      </div>

      <ReportWorkbench
        reportId={id}
        summary={report.summary ?? ''}
        originalText={report.originalText ?? ''}
        media={media.map((m) => ({
          id: m.id,
          kind: m.kind,
          originalKey: m.originalKey,
          derivedKey: m.derivedKey,
          excluded: m.excluded,
          foreignWatermark: m.foreignWatermark,
        }))}
        approved={report.status === 'approved' || (report.status === 'resolved' && report.mediaApproved)}
        channelText={channelText}
        canRetryChannel={canRetryChannel(lastChannel)}
        instagramCaption={instagramCaption}
        instagramConfigured={!!env.IG_USER_ID && !!env.IG_ACCESS_TOKEN}
      >
        <div className="flex flex-col gap-3">
          <Section title="Permiso para publicar el original">
            {report.originalConsent ? CONSENT[report.originalConsent] : 'Sin respuesta todavía'}
          </Section>
          <Section title="Contacto (solo para admins)">
            {contact ? (
              <>
                {contact.displayName && <p className="font-semibold">{contact.displayName}</p>}
                {contact.phone ? (
                  <p>
                    {contact.phone} ·{' '}
                    <a className="font-semibold underline underline-offset-2" href={`https://wa.me/${phoneDigits}`} rel="noopener noreferrer" target="_blank">
                      Abrir en WhatsApp
                    </a>
                  </p>
                ) : (
                  <p className="text-[var(--roca)]">Sin teléfono.</p>
                )}
              </>
            ) : (
              <p className="text-[var(--roca)]">Sin contacto.</p>
            )}
          </Section>
          {matches.length > 0 && (
            <Section title="Coincidencias de patente">
              <ul className="space-y-1">
                {matches.map((m) => {
                  const other = m.theftReportId === id ? m.sightingReportId : m.theftReportId;
                  return (
                    <li key={m.id}>
                      {report.plateNormalized ?? 'Patente'} · {m.kind === 'exact' ? 'exacta' : 'posible'} ·{' '}
                      {m.notifiedAt ? 'vecino avisado' : 'sin avisar'} ·{' '}
                      <Link className="font-semibold underline underline-offset-2" href={`/admin/reports/${other}`}>
                        ver el otro reporte
                      </Link>
                    </li>
                  );
                })}
              </ul>
            </Section>
          )}
          <Section title="Publicaciones">
            {pubs.length === 0 ? (
              <p className="text-[var(--roca)]">Todavía no se publicó nada.</p>
            ) : (
              <ul className="space-y-2">
                {pubs.map((p) => (
                  <li key={p.id}>
                    <p className="font-semibold">
                      {p.target === 'channel' ? 'Canal' : 'Instagram'} · {p.format} · {PUB_STATUS[p.status]}
                    </p>
                    <p className="text-xs text-[var(--roca)]">{dateFmt.format(p.publishedAt ?? p.createdAt)}</p>
                    {p.permalink && (
                      <a
                        href={p.permalink}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="text-sm font-semibold underline underline-offset-2"
                      >
                        Ver en Instagram
                      </a>
                    )}
                    {p.error && <p className="text-xs font-medium text-[var(--alerta)]">{p.error}</p>}
                    {p.id === lastInstagram?.id && p.status === 'failed' && p.format !== 'reel' && p.format !== 'text' && (
                      <RetryInstagramButton reportId={id} format={p.format} caption={p.caption ?? ''} />
                    )}
                  </li>
                ))}
              </ul>
            )}
          </Section>
        </div>
      </ReportWorkbench>
      <LiveRefresh />
    </main>
  );
}


export default function ReportPage(props: PageProps<'/admin/reports/[id]'>) {
  return (
    <Suspense fallback={<p className="p-6 text-[var(--roca)]">Cargando…</p>}>
      <ReportContent params={props.params} />
    </Suspense>
  );
}
