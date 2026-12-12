import { Suspense } from 'react';
import { connection } from 'next/server';
import { PublicShell } from '@/app/public-shell';
import { listPublicEntries } from '@/src/reports/public';
import { ReportsMap } from './map-loader';
import type { MapPin } from './map';

async function MapData() {
  await connection();
  const entries = await listPublicEntries();
  const pins: MapPin[] = entries.map(({ report: r, createdAt }) => ({
    id: r.id,
    category: r.category,
    subtype: r.subtype,
    lat: r.lat!,
    lng: r.lng!,
    summary: r.summary,
    resolved: r.resolved,
    createdAt,
  }));
  return <ReportsMap pins={pins} />;
}

export default function HomePage() {
  return (
    <PublicShell wide>
      <Suspense fallback={<div className="map-loading">Cargando mapa…</div>}>
        <MapData />
      </Suspense>
    </PublicShell>
  );
}
