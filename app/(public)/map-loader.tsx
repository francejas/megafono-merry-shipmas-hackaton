'use client';

import dynamic from 'next/dynamic';

// Leaflet usa `window` al importarse: el mapa se carga solo en el navegador.
const Map = dynamic(() => import('./map'), {
  ssr: false,
  loading: () => <div className="map-loading">Cargando mapa…</div>,
});

export { Map as ReportsMap };
