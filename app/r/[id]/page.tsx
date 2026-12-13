import type { Metadata } from 'next';
import Link from 'next/link';
import { notFound } from 'next/navigation';
import { connection } from 'next/server';
import { Suspense } from 'react';
import { z } from 'zod';
import { PublicShell } from '@/app/public-shell';
import { ReportsMap } from '@/app/(public)/map-loader';
import { env } from '@/src/config/env';
import { needsNoIntervene } from '@/src/domain/categories';
import { categoryLabel, NO_INTERVENE } from '@/src/domain/texts';
import { getPublicReport } from '@/src/reports/public';

const when = new Intl.DateTimeFormat('es-AR', {
  timeZone: env.TZ_DISPLAY,
  dateStyle: 'long',
  timeStyle: 'short',
  hourCycle: 'h23',
});

async function load(params: PageProps<'/r/[id]'>['params']) {
  const parsed = z.uuid().safeParse((await params).id);
  if (!parsed.success) return null;
  return getPublicReport(parsed.data);
}

export async function generateMetadata({ params }: PageProps<'/r/[id]'>): Promise<Metadata> {
  const r = await load(params);
  if (!r) return { title: 'Megáfono' };
  return {
    title: `${categoryLabel(r.category, r.subtype)} · Megáfono`,
    description: r.summary,
    openGraph: { title: `${categoryLabel(r.category, r.subtype)} · Megáfono`, description: r.summary },
  };
}

async function Report({ params }: { params: PageProps<'/r/[id]'>['params'] }) {
  await connection();
  const r = await load(params);
  if (!r) notFound();
  const label = categoryLabel(r.category, r.subtype);
  const date = r.occurredAt ? when.format(new Date(r.occurredAt)) : `Reportado el ${when.format(new Date(r.createdAt))}`;

  return (
    <article className="rep">
      <div className="rep-eyebrow">
        {r.resolved && <span className="rep-tag rep-tag-ok">Resuelto</span>}
        <time dateTime={r.occurredAt ?? r.createdAt}>{date}</time>
      </div>
      <h1>{label}</h1>
      <p className="rep-summary">{r.summary}</p>

      {r.lat !== null && r.lng !== null && (
        <ReportsMap
          pins={[
            {
              id: r.id,
              category: r.category,
              subtype: r.subtype,
              lat: r.lat,
              lng: r.lng,
              summary: r.summary,
              resolved: r.resolved,
              createdAt: r.createdAt,
            },
          ]}
          compact
        />
      )}

      {r.mediaUrls.length > 0 && (
        <div className="rep-photos">
          {r.mediaUrls.map((u) => (
            // eslint-disable-next-line @next/next/no-img-element
            <img key={u} src={u} alt={`Foto del reporte: ${label}`} loading="lazy" />
          ))}
        </div>
      )}

      {r.originalText && (
        <section className="rep-card">
          <h2>Mensaje original</h2>
          <p>{r.originalText}</p>
        </section>
      )}

      {r.contactPhone && (
        <section className="rep-card">
          <h2>Contacto del vecino</h2>
          <a className="rep-phone" href={`tel:${r.contactPhone}`}>
            {r.contactPhone}
          </a>
        </section>
      )}

      {needsNoIntervene(r.category) && <p className="rep-warn">{NO_INTERVENE}</p>}
      <Link className="rep-back" href="/">
        Ver el mapa
      </Link>
    </article>
  );
}

export default function ReportPage({ params }: PageProps<'/r/[id]'>) {
  return (
    <PublicShell>
      <Suspense fallback={<p>Cargando…</p>}>
        <Report params={params} />
      </Suspense>
    </PublicShell>
  );
}
