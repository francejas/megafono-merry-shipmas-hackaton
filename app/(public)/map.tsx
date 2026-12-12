'use client';

import L from 'leaflet';
import 'leaflet/dist/leaflet.css';
import { useMemo, useState } from 'react';
import { MapContainer, Marker, Popup, TileLayer } from 'react-leaflet';
import { CATEGORIES, type Category } from '@/src/domain/categories';
import { categoryLabel } from '@/src/domain/texts';
import { CATEGORY_TONE, GLYPH, TONE_COLOR } from './category-style';

const MDP: [number, number] = [-38.0055, -57.5426];
const RANGES = [
  { id: '24h', label: 'Últimas 24 h', ms: 24 * 3600e3 },
  { id: '7d', label: '7 días', ms: 7 * 24 * 3600e3 },
  { id: '30d', label: '30 días', ms: 30 * 24 * 3600e3 },
  { id: 'all', label: 'Todo', ms: Infinity },
] as const;

function pin(category: Category, resolved: boolean) {
  const color = resolved ? '#7b8c93' : TONE_COLOR[CATEGORY_TONE[category]];
  return L.divIcon({
    className: 'pin-wrap',
    html: `<span class="pin" style="--pin:${color}"><b>${GLYPH[category]}</b></span>`,
    iconSize: [34, 42],
    iconAnchor: [17, 40],
    popupAnchor: [0, -36],
  });
}

/** Lo mínimo que el mapa necesita de cada reporte: nada de texto original, fotos ni teléfono. */
export type MapPin = {
  id: string;
  category: Category;
  subtype?: string;
  lat: number;
  lng: number;
  summary: string;
  resolved: boolean;
  createdAt: string;
};
/** `embedded`: el mapa está dentro de una página que se scrollea; la rueda no hace zoom para no atrapar el scroll. */
type Props = { pins: MapPin[]; compact?: boolean; embedded?: boolean };

export default function ReportsMap({ pins, compact = false, embedded = false }: Props) {
  const [cat, setCat] = useState<Category | 'all'>('all');
  const [range, setRange] = useState<(typeof RANGES)[number]['id']>('all');
  // Fijo durante la vida del mapa: el filtro "últimas 24 h" no cambia solo mientras mirás.
  const [now] = useState(() => Date.now());

  const shown = useMemo(() => {
    if (compact) return pins;
    const ms = RANGES.find((r) => r.id === range)!.ms;
    return pins.filter((p) => (cat === 'all' || p.category === cat) && now - Date.parse(p.createdAt) <= ms);
  }, [pins, compact, cat, range, now]);

  const center: [number, number] =
    compact && shown[0] ? [shown[0].lat, shown[0].lng] : MDP;

  return (
    <div className={compact ? 'map-box map-box-compact' : 'map-box'}>
      {!compact && (
        <div className="filters">
          <label>
            <span>Tipo</span>
            <select value={cat} onChange={(e) => setCat(e.target.value as Category | 'all')}>
              <option value="all">Todos</option>
              {CATEGORIES.map((c) => (
                <option key={c} value={c}>
                  {categoryLabel(c)}
                </option>
              ))}
            </select>
          </label>
          <label>
            <span>Cuándo</span>
            <select value={range} onChange={(e) => setRange(e.target.value as typeof range)}>
              {RANGES.map((r) => (
                <option key={r.id} value={r.id}>
                  {r.label}
                </option>
              ))}
            </select>
          </label>
          <output>{shown.length === 1 ? '1 reporte' : `${shown.length} reportes`}</output>
        </div>
      )}
      <MapContainer center={center} zoom={compact ? 16 : 13} scrollWheelZoom={!compact && !embedded} className="leaflet-host">
        <TileLayer
          attribution="© OpenStreetMap"
          url="https://tile.openstreetmap.org/{z}/{x}/{y}.png"
        />
        {shown.map((r) => (
          <Marker key={r.id} position={[r.lat, r.lng]}
            icon={pin(r.category, r.resolved)}
            title={categoryLabel(r.category, r.subtype)}
            alt={categoryLabel(r.category, r.subtype)}
          >
            {!compact && (
              <Popup>
                <strong>{categoryLabel(r.category, r.subtype)}</strong>
                {r.resolved && <em> · Resuelto</em>}
                <p>{r.summary.length > 110 ? `${r.summary.slice(0, 110)}…` : r.summary}</p>
                <a href={`/r/${r.id}`}>Ver el reporte</a>
              </Popup>
            )}
          </Marker>
        ))}
      </MapContainer>
    </div>
  );
}
