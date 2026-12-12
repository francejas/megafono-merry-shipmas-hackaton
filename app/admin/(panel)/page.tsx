import Link from 'next/link';
import { Suspense } from 'react';
import { getAdminContext } from '@/src/auth/guards';
import { labelOf, relativeTime } from '@/src/reports/format';
import {
  loadMatches,
  loadQueue,
  parseTab,
  QUEUE_LIMIT,
  TABS,
  type MatchItem,
  type QueueItem,
  type QueueTab,
} from '@/src/reports/queue';
import { LiveRefresh } from './live-refresh';

const TAB_LABEL: Record<QueueTab, string> = {
  pendientes: 'Pendientes',
  urgentes: 'Urgentes',
  coincidencias: 'Coincidencias',
  publicados: 'Publicados',
};

const EMPTY: Record<QueueTab, string> = {
  pendientes: 'No hay reportes esperando revisión.',
  urgentes: 'No hay urgencias abiertas.',
  coincidencias: 'Todavía no hubo coincidencias de patente.',
  publicados: 'Todavía no aprobaste ningún reporte.',
};

function Badge({ tone, children }: { tone: 'urgent' | 'held' | 'ok' | 'plain'; children: React.ReactNode }) {
  const styles = {
    urgent: 'bg-[var(--baliza)] text-[var(--mar)]',
    held: 'bg-[var(--alerta)] text-white',
    ok: 'bg-[var(--mar)] text-[var(--espuma)]',
    plain: 'border border-[var(--sal)] text-[var(--roca)]',
  }[tone];
  return <span className={`rounded-md px-2 py-0.5 text-xs font-bold ${styles}`}>{children}</span>;
}

function ReportCard({ r }: { r: QueueItem }) {
  const rail = r.urgent ? 'var(--baliza)' : r.status === 'held' ? 'var(--alerta)' : r.status === 'visible' ? 'var(--roca)' : 'var(--mar)';
  return (
    <li>
      <Link
        href={`/admin/reports/${r.id}`}
        className="block rounded-xl border border-[var(--sal)] bg-white p-4 pl-5 [border-left:6px_solid_var(--rail)] active:bg-[var(--espuma)]"
        style={{ '--rail': rail } as React.CSSProperties}
      >
        <div className="flex items-baseline justify-between gap-3">
          <h2 className="text-base font-bold">{labelOf(r.category, r.subtype)}</h2>
          <time dateTime={r.createdAt.toISOString()} className="shrink-0 text-xs text-[var(--roca)]">
            {relativeTime(r.createdAt)}
          </time>
        </div>
        <p className="mt-1 line-clamp-2 text-sm">{r.summary ?? 'Sin resumen'}</p>
        {r.addressText && <p className="mt-1 text-xs text-[var(--roca)]">{r.addressText}</p>}
        <div className="mt-3 flex flex-wrap gap-1.5">
          {r.urgent && <Badge tone="urgent">Urgente</Badge>}
          {r.status === 'held' && (
            <Badge tone="held">
              Retenido{r.sensitiveReasons.length ? `: ${r.sensitiveReasons.join(', ')}` : ''}
            </Badge>
          )}
          {r.status === 'approved' && <Badge tone="ok">Aprobado</Badge>}
          {r.status === 'resolved' && <Badge tone="plain">Resuelto</Badge>}
          {r.mediaCount > 0 && (
            <Badge tone="plain">
              {r.mediaCount} {r.mediaCount === 1 ? 'archivo' : 'archivos'}
            </Badge>
          )}
          {r.plateNormalized && <Badge tone="plain">{r.plateNormalized}</Badge>}
        </div>
      </Link>
    </li>
  );
}

function MatchCard({ m }: { m: MatchItem }) {
  return (
    <li className="rounded-xl border border-[var(--sal)] bg-white p-4 pl-5 [border-left:6px_solid_var(--baliza)]">
      <div className="flex flex-wrap items-center gap-2">
        <h2 className="text-base font-bold">{m.plate ?? 'Sin patente'}</h2>
        <Badge tone={m.kind === 'exact' ? 'urgent' : 'plain'}>{m.kind === 'exact' ? 'Exacta' : 'Posible'}</Badge>
        <Badge tone={m.notified ? 'ok' : 'plain'}>{m.notified ? 'Vecino avisado' : 'Sin avisar'}</Badge>
        <time dateTime={m.createdAt.toISOString()} className="ml-auto text-xs text-[var(--roca)]">
          {relativeTime(m.createdAt)}
        </time>
      </div>
      <dl className="mt-3 space-y-2 text-sm">
        <div>
          <dt className="text-xs font-semibold text-[var(--roca)]">Robo</dt>
          <dd>
            <Link className="underline underline-offset-2" href={`/admin/reports/${m.theft.id}`}>
              {m.theft.summary ?? 'Sin resumen'}
            </Link>
            {m.theft.addressText && <span className="text-[var(--roca)]"> · {m.theft.addressText}</span>}
          </dd>
        </div>
        <div>
          <dt className="text-xs font-semibold text-[var(--roca)]">{labelOf(m.sighting.category, null)}</dt>
          <dd>
            <Link className="underline underline-offset-2" href={`/admin/reports/${m.sighting.id}`}>
              {m.sighting.summary ?? 'Sin resumen'}
            </Link>
            {m.sighting.addressText && <span className="text-[var(--roca)]"> · {m.sighting.addressText}</span>}
          </dd>
        </div>
      </dl>
    </li>
  );
}

async function QueueContent({ searchParams }: { searchParams: PageProps<'/admin'>['searchParams'] }) {
  await getAdminContext();
  const tab = parseTab((await searchParams).tab);
  const data = tab === 'coincidencias' ? await loadMatches() : await loadQueue(tab);
  return (
    <>
      <nav
        aria-label="Cola de reportes"
        className="sticky top-0 z-10 flex gap-1 overflow-x-auto bg-[var(--mar-2)] px-2 py-2"
      >
        {TABS.map((t) => (
          <Link
            key={t}
            href={t === 'pendientes' ? '/admin' : `/admin?tab=${t}`}
            aria-current={t === tab ? 'page' : undefined}
            className={`flex h-11 shrink-0 items-center rounded-lg px-4 text-sm font-semibold ${
              t === tab ? 'bg-[var(--baliza)] text-[var(--mar)]' : 'text-[var(--espuma)]'
            }`}
          >
            {TAB_LABEL[t]}
          </Link>
        ))}
      </nav>
      <main className="flex flex-1 flex-col gap-3 px-4 py-4 pb-[calc(env(safe-area-inset-bottom)+1.5rem)]">
        <LiveRefresh />
        <h1 className="sr-only">{TAB_LABEL[tab]}</h1>
        {data.items.length === 0 ? (
          <p className="rounded-xl border border-dashed border-[var(--sal)] p-8 text-center text-[var(--roca)]">
            {EMPTY[tab]}
          </p>
        ) : (
          <ul className="flex flex-col gap-3">
            {tab === 'coincidencias'
              ? (data.items as MatchItem[]).map((m) => <MatchCard key={m.id} m={m} />)
              : (data.items as QueueItem[]).map((r) => <ReportCard key={r.id} r={r} />)}
          </ul>
        )}
        {data.more && (
          <p className="text-center text-sm text-[var(--roca)]">Mostrando los {QUEUE_LIMIT} más recientes</p>
        )}
      </main>
    </>
  );
}

export default function AdminHome(props: PageProps<'/admin'>) {
  return (
    <Suspense fallback={<p className="p-6 text-[var(--roca)]">Cargando…</p>}>
      <QueueContent searchParams={props.searchParams} />
    </Suspense>
  );
}
