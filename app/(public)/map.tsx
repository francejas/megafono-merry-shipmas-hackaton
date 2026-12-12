'use client';

import L from 'leaflet';
import 'leaflet/dist/leaflet.css';
import { useEffect, useMemo, useRef, useState } from 'react';
import { MapContainer, Marker, Popup, TileLayer, useMap } from 'react-leaflet';
import { CATEGORIES, type Category } from '@/src/domain/categories';
import { categoryLabel } from '@/src/domain/texts';
import { CATEGORY_TONE, GLYPH, TONE_COLOR, type Tone } from './category-style';

const MDP: [number, number] = [-38.0055, -57.5426];
const RANGES = [
  { id: '24h', label: '24 h', ms: 24 * 3600e3 },
  { id: '7d', label: '7 días', ms: 7 * 24 * 3600e3 },
  { id: '30d', label: '30 días', ms: 30 * 24 * 3600e3 },
  { id: 'all', label: 'Todo', ms: Infinity },
] as const;
type RangeId = (typeof RANGES)[number]['id'];

const TONES: { tone: Tone; title: string }[] = [
  { tone: 'seguridad', title: 'Seguridad' },
  { tone: 'ciudad', title: 'La ciudad' },
  { tone: 'vecinos', title: 'Entre vecinos' },
];
const RESOLVED_COLOR = '#7b8c93';

function pin(category: Category, resolved: boolean, active = false) {
  const color = resolved ? RESOLVED_COLOR : TONE_COLOR[CATEGORY_TONE[category]];
  return L.divIcon({
    className: 'pin-wrap',
    html: `<span class="pin${active ? ' pin-active' : ''}" style="--pin:${color}"><b>${GLYPH[category]}</b></span>`,
    iconSize: [34, 42],
    iconAnchor: [17, 40],
    popupAnchor: [0, -36],
  });
}

const rtf = new Intl.RelativeTimeFormat('es-AR', { numeric: 'auto' });
/** "hace 3 horas", "ayer", "hace 2 semanas". */
function ago(iso: string, now: number): string {
  const s = (Date.parse(iso) - now) / 1000;
  const steps: [number, Intl.RelativeTimeFormatUnit][] = [
    [60, 'second'],
    [3600, 'minute'],
    [86400, 'hour'],
    [604800, 'day'],
    [2629800, 'week'],
    [31557600, 'month'],
    [Infinity, 'year'],
  ];
  let unit: Intl.RelativeTimeFormatUnit = 'second';
  let size = 1;
  for (const [limit, u] of steps) {
    unit = u;
    if (Math.abs(s) < limit) break;
    size = limit;
  }
  return rtf.format(Math.round(s / size), unit);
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

/** Encuadra los pines visibles cada vez que cambia el filtro, y centra el elegido desde la lista. */
function MapSync({ shown, selected, markers }: { shown: MapPin[]; selected: string | null; markers: React.RefObject<Map<string, L.Marker>> }) {
  const map = useMap();
  useEffect(() => {
    if (shown.length === 0) return;
    // El contenedor puede haber cambiado de tamaño desde que se creó el mapa (carga diferida, fuentes).
    map.invalidateSize();
    if (shown.length === 1) map.setView([shown[0].lat, shown[0].lng], 15);
    else map.fitBounds(L.latLngBounds(shown.map((p) => [p.lat, p.lng] as [number, number])), { padding: [40, 40], maxZoom: 15 });
  }, [map, shown]);
  useEffect(() => {
    if (!selected) return;
    const m = markers.current.get(selected);
    if (!m) return;
    const reduce = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    map.setView(m.getLatLng(), Math.max(map.getZoom(), 15), { animate: !reduce });
    m.openPopup();
  }, [map, selected, markers]);
  return null;
}

export default function ReportsMap({ pins, compact = false, embedded = false }: Props) {
  const [cat, setCat] = useState<Category | 'all'>('all');
  const [range, setRange] = useState<RangeId>('all');
  const [selected, setSelected] = useState<string | null>(null);
  const markers = useRef(new Map<string, L.Marker>());
  const mapBox = useRef<HTMLDivElement>(null);
  // Fijo durante la vida del mapa: el filtro "últimas 24 h" no cambia solo mientras mirás.
  const [now] = useState(() => Date.now());

  const inRange = useMemo(() => {
    const ms = RANGES.find((r) => r.id === range)!.ms;
    return pins
      .filter((p) => now - Date.parse(p.createdAt) <= ms)
      .sort((a, b) => Date.parse(b.createdAt) - Date.parse(a.createdAt));
  }, [pins, range, now]);

  const counts = useMemo(() => {
    const c = new Map<Category, number>();
    for (const p of inRange) c.set(p.category, (c.get(p.category) ?? 0) + 1);
    return c;
  }, [inRange]);

  const shown = useMemo(
    () => (compact ? pins : inRange.filter((p) => cat === 'all' || p.category === cat)),
    [compact, pins, inRange, cat],
  );

  if (compact) {
    const p = pins[0];
    return (
      <div className="map-box map-box-compact">
        <MapContainer center={p ? [p.lat, p.lng] : MDP} zoom={16} scrollWheelZoom={false} className="leaflet-host">
          <TileLayer attribution="© OpenStreetMap" url="https://tile.openstreetmap.org/{z}/{x}/{y}.png" />
          {pins.map((r) => (
            <Marker key={r.id} position={[r.lat, r.lng]} icon={pin(r.category, r.resolved)}
              title={categoryLabel(r.category, r.subtype)} alt={categoryLabel(r.category, r.subtype)} />
          ))}
        </MapContainer>
      </div>
    );
  }

  const pick = (id: string) => {
    setSelected(id);
    // En celular la lista queda abajo del mapa: se sube para ver el pin.
    if (mapBox.current && mapBox.current.getBoundingClientRect().top < 0) mapBox.current.scrollIntoView({ block: 'start' });
  };

  return (
    <div className="mapx">
      <div className="mapx-tools">
        <div className="seg" role="group" aria-label="Período">
          {RANGES.map((r) => (
            <button key={r.id} type="button" aria-pressed={range === r.id} onClick={() => setRange(r.id)}>
              {r.label}
            </button>
          ))}
        </div>
        <div className="chips" role="group" aria-label="Tipo de reporte">
          <button type="button" className="chip chip-all" aria-pressed={cat === 'all'} onClick={() => setCat('all')}>
            Todos <span className="chip-n">{inRange.length}</span>
          </button>
          {TONES.map(({ tone, title }) => (
            <span key={tone} className="chip-group">
              <span className="chip-group-title">{title}</span>
              {CATEGORIES.filter((c) => CATEGORY_TONE[c] === tone).map((c) => {
                const n = counts.get(c) ?? 0;
                return (
                  <button key={c} type="button" className="chip" aria-pressed={cat === c}
                    data-empty={n === 0 || undefined}
                    onClick={() => setCat(cat === c ? 'all' : c)}>
                    <span className="dot" style={{ '--pin': TONE_COLOR[tone] } as React.CSSProperties} aria-hidden="true">
                      {GLYPH[c]}
                    </span>
                    {categoryLabel(c)} <span className="chip-n">{n}</span>
                  </button>
                );
              })}
            </span>
          ))}
        </div>
      </div>

      <div className="mapx-body">
        <div className="mapx-map" ref={mapBox}>
          <MapContainer center={MDP} zoom={13} scrollWheelZoom={!embedded} className="leaflet-host">
            <TileLayer attribution="© OpenStreetMap" url="https://tile.openstreetmap.org/{z}/{x}/{y}.png" />
            <MapSync shown={shown} selected={selected} markers={markers} />
            {shown.map((r) => (
              <Marker
                key={r.id}
                position={[r.lat, r.lng]}
                icon={pin(r.category, r.resolved, r.id === selected)}
                title={categoryLabel(r.category, r.subtype)}
                alt={categoryLabel(r.category, r.subtype)}
                ref={(m) => {
                  if (m) markers.current.set(r.id, m);
                  else markers.current.delete(r.id);
                }}
                eventHandlers={{ click: () => setSelected(r.id) }}
              >
                <Popup>
                  <strong>{categoryLabel(r.category, r.subtype)}</strong>
                  {r.resolved && <em> · Resuelto</em>}
                  <p>{r.summary.length > 110 ? `${r.summary.slice(0, 110)}…` : r.summary}</p>
                  <a href={`/r/${r.id}`}>Ver el reporte</a>
                </Popup>
              </Marker>
            ))}
          </MapContainer>
          {shown.length === 0 && (
            <div className="mapx-empty" role="status">
              <p>No hay reportes de este tipo en este período.</p>
              <button type="button" onClick={() => { setCat('all'); setRange('all'); }}>
                Ver todos los reportes
              </button>
            </div>
          )}
        </div>

        <section className="mapx-list" aria-labelledby="mapx-list-title">
          <h3 id="mapx-list-title" aria-live="polite">
            {shown.length === 1 ? '1 reporte' : `${shown.length} reportes`}
          </h3>
          {shown.length === 0 && <p className="mapx-none">Probá con otro tipo o con un período más largo.</p>}
          <ol>
            {shown.map((r) => (
              <li key={r.id} className={r.id === selected ? 'is-active' : undefined}>
                <span className="dot" style={{ '--pin': r.resolved ? RESOLVED_COLOR : TONE_COLOR[CATEGORY_TONE[r.category]] } as React.CSSProperties} aria-hidden="true">
                  {GLYPH[r.category]}
                </span>
                <div className="mapx-item">
                  <p className="mapx-item-head">
                    <b>{categoryLabel(r.category, r.subtype)}</b>
                    {r.resolved && <span className="mapx-ok">Resuelto</span>}
                    <time dateTime={r.createdAt}>{ago(r.createdAt, now)}</time>
                  </p>
                  <p className="mapx-sum">{r.summary}</p>
                  <p className="mapx-acts">
                    <button type="button" onClick={() => pick(r.id)}>
                      Ver en el mapa
                    </button>
                    <a href={`/r/${r.id}`}>Abrir el reporte</a>
                  </p>
                </div>
              </li>
            ))}
          </ol>
        </section>
      </div>
    </div>
  );
}
