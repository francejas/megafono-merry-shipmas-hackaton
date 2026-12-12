import { env } from '@/src/config/env';
import { MDP_BOUNDS, isInMdp } from '@/src/domain/geo';

/*
 * Geocodificación: Google (clave demo) -> Nominatim (fallback) -> null. Todo resultado se cachea.
 *
 * Google: la Maps Demo Key (sin facturación, cuota diaria chica) cubre Geocoding API v4,
 * Places API (New), Maps JS, Routes computeRoutes, etc. No cubre Geocoding v3 (legacy).
 * Elección: Geocoding v4, GET https://geocode.googleapis.com/v4/geocode/address/{texto codificado}
 *   (forma de ruta, la del ejemplo curl oficial de start-v4; la referencia REST también lista `addressQuery`
 *   como parámetro de query, pero no lo mostramos así porque no se pudo verificar con una clave real).
 *   Query: `locationBias.rectangle.{low,high}.{latitude,longitude}` (rectangle: low = SO, high = NE, según la
 *   referencia RPC google.maps.geocode.v4), `regionCode`, `languageCode`. Clave en el header X-Goog-Api-Key.
 *   Respuesta: results[].location.{latitude,longitude}, granularity, formattedAddress.
 * Docs consultadas:
 *   https://developers.google.com/maps/documentation/geocoding/usage-and-billing  (demo key y APIs cubiertas)
 *   https://developers.google.com/maps/documentation/geocoding/start-v4           (request/response de ejemplo)
 *   https://developers.google.com/maps/documentation/geocoding/reference/rest/v4/geocode.address/geocodeAddress
 *   https://developers.google.com/maps/documentation/geocoding/reference/rpc/google.maps.geocode.v4  (LocationBias)
 * Nominatim: https://nominatim.org/release-docs/latest/api/Search/ (viewbox = x1,y1,x2,y2 = lon,lat,lon,lat).
 *
 * Confianza (0..1):
 *  - Google, por `granularity`: ROOFTOP 0.95, RANGE_INTERPOLATED 0.85, GEOMETRIC_CENTER 0.7, APPROXIMATE 0.5
 *    (otro valor: 0.5); si `partialMatch`, x0.8.
 *  - Nominatim: 0.4 + 0.5*importance (0..1), +0.1 si place_rank >= 26 (calle o más preciso); tope 1.
 */

export type GeocodeSource = 'google' | 'nominatim' | 'cache';
export interface GeocodeResult {
  lat: number;
  lng: number;
  label: string;
  confidence: number;
  source: GeocodeSource;
}

export interface GeocodeCache {
  get(key: string): Promise<GeocodeResult | null>;
  set(key: string, r: GeocodeResult): Promise<void>;
}

export interface Gate {
  run<T>(fn: () => Promise<T>): Promise<T>;
}

export interface GeocodeDeps {
  fetch?: typeof fetch;
  cache?: GeocodeCache;
  /** `undefined` usa env.GOOGLE_MAPS_KEY; `null` fuerza saltear Google. */
  googleKey?: string | null;
  userAgent?: string;
  nominatimGate?: Gate;
  /** Para tests: tope de cada llamada (por defecto FETCH_TIMEOUT_MS). */
  timeoutMs?: number;
}

const GOOGLE_URL = 'https://geocode.googleapis.com/v4/geocode/address';
const NOMINATIM_URL = 'https://nominatim.openstreetmap.org/search';
const CITY_SUFFIX = ', Mar del Plata, Buenos Aires';
const NOMINATIM_MIN_GAP_MS = 1000;
/** Tope de cada llamada a Google o Nominatim: uno colgado no frena el runner ni el turno de Nominatim (B-7). */
export const FETCH_TIMEOUT_MS = 10_000;

export function normalizeQuery(text: string): string {
  return text.trim().toLowerCase().replace(/\s+/g, ' ');
}

/** Mutex por cadena de promesas: separa las ejecuciones por al menos `minGapMs`. Reloj inyectable. */
export function createGate(
  minGapMs: number,
  clock: { now(): number; sleep(ms: number): Promise<void> } = {
    now: () => Date.now(),
    sleep: (ms) => new Promise((r) => setTimeout(r, ms)),
  },
): Gate {
  let chain: Promise<unknown> = Promise.resolve();
  let last = Number.NEGATIVE_INFINITY;
  return {
    run<T>(fn: () => Promise<T>): Promise<T> {
      const next = chain.then(async () => {
        const wait = last + minGapMs - clock.now();
        if (wait > 0) await clock.sleep(wait);
        last = clock.now();
        return fn();
      });
      chain = next.catch(() => undefined);
      return next;
    },
  };
}

const defaultGate = createGate(NOMINATIM_MIN_GAP_MS);

const GOOGLE_GRANULARITY: Record<string, number> = {
  ROOFTOP: 0.95,
  RANGE_INTERPOLATED: 0.85,
  GEOMETRIC_CENTER: 0.7,
  APPROXIMATE: 0.5,
};

function warn(msg: string, err?: unknown) {
  console.warn(`[geocode] ${msg}${err instanceof Error ? `: ${err.message}` : ''}`);
}

/** Primer resultado de Google dentro de MDP, y si es una intersección. */
async function googleQuery(
  text: string,
  key: string,
  f: typeof fetch,
  timeoutMs: number,
): Promise<{ result: GeocodeResult; intersection: boolean } | null> {
  const params = new URLSearchParams({
    regionCode: 'AR',
    languageCode: 'es',
    'locationBias.rectangle.low.latitude': String(MDP_BOUNDS.south),
    'locationBias.rectangle.low.longitude': String(MDP_BOUNDS.west),
    'locationBias.rectangle.high.latitude': String(MDP_BOUNDS.north),
    'locationBias.rectangle.high.longitude': String(MDP_BOUNDS.east),
  });
  const url = `${GOOGLE_URL}/${encodeURIComponent(text + CITY_SUFFIX)}?${params}`;
  const res = await f(url, { headers: { 'X-Goog-Api-Key': key }, signal: AbortSignal.timeout(timeoutMs) });
  if (!res.ok) throw new Error(`Google HTTP ${res.status}`);
  const body = (await res.json()) as {
    results?: {
      location?: { latitude: number; longitude: number };
      types?: string[];
      granularity?: string;
      formattedAddress?: string;
      partialMatch?: boolean;
    }[];
  };
  // El sesgo no restringe: se toma el primer resultado dentro de MDP.
  for (const r of body.results ?? []) {
    if (!r.location) continue;
    const p = { lat: r.location.latitude, lng: r.location.longitude };
    if (!isInMdp(p)) continue;
    const base = GOOGLE_GRANULARITY[r.granularity ?? ''] ?? 0.5;
    return {
      result: { ...p, label: r.formattedAddress ?? text, confidence: r.partialMatch ? base * 0.8 : base, source: 'google' },
      intersection: r.types?.includes('intersection') ?? false,
    };
  }
  return null;
}

const CORNER = /^(.+?)\s+(?:y|e|&|esquina|esq\.?)\s+(.+)$/i;
const HAS_STREET_TYPE = /^(?:av\.?|avda\.?|avenida|calle|diagonal|diag\.?|boulevard|bv\.?|pasaje)\s/i;

/**
 * Para una esquina ("A y B"), las variantes con "Avenida" delante de cada calle. Google resuelve
 * "Avenida Constitución y Marcos Sastre" como intersección, pero con "Constitución y Marcos Sastre" devuelve
 * solo el centro de Marcos Sastre (probado el 2026-12-11).
 */
export function intersectionVariants(text: string): string[] {
  const m = CORNER.exec(text.trim());
  if (!m) return [];
  const [a, b] = [m[1]!.trim(), m[2]!.trim()];
  const out: string[] = [];
  if (!HAS_STREET_TYPE.test(a)) out.push(`Avenida ${a} y ${b}`);
  if (!HAS_STREET_TYPE.test(b)) out.push(`${a} y Avenida ${b}`);
  return out;
}

/**
 * Si el texto es una esquina y Google no devuelve una intersección, prueba las variantes con "Avenida" y usa la
 * primera que sí lo sea. Si ninguna lo es (o una variante falla), queda el primer resultado.
 */
async function googleLookup(text: string, key: string, f: typeof fetch, timeoutMs: number): Promise<GeocodeResult | null> {
  const first = await googleQuery(text, key, f, timeoutMs);
  if (first?.intersection) return first.result;
  for (const variant of intersectionVariants(text)) {
    try {
      const r = await googleQuery(variant, key, f, timeoutMs);
      if (r?.intersection) return r.result;
    } catch (e) {
      warn('Google falló con una variante de la esquina', e);
      break;
    }
  }
  return first?.result ?? null;
}

async function nominatimLookup(
  text: string,
  f: typeof fetch,
  userAgent: string,
  gate: Gate,
  timeoutMs: number,
): Promise<GeocodeResult | null> {
  const params = new URLSearchParams({
    q: text + CITY_SUFFIX,
    format: 'jsonv2',
    limit: '1',
    countrycodes: 'ar',
    'accept-language': 'es',
    viewbox: `${MDP_BOUNDS.west},${MDP_BOUNDS.north},${MDP_BOUNDS.east},${MDP_BOUNDS.south}`,
    bounded: '1',
  });
  const res = await gate.run(() =>
    f(`${NOMINATIM_URL}?${params}`, { headers: { 'User-Agent': userAgent }, signal: AbortSignal.timeout(timeoutMs) }),
  );
  if (!res.ok) throw new Error(`Nominatim HTTP ${res.status}`);
  const body = (await res.json()) as {
    lat: string;
    lon: string;
    display_name?: string;
    importance?: number;
    place_rank?: number;
  }[];
  for (const r of body) {
    const p = { lat: Number(r.lat), lng: Number(r.lon) };
    if (!Number.isFinite(p.lat) || !Number.isFinite(p.lng) || !isInMdp(p)) continue;
    const confidence = Math.min(1, 0.4 + 0.5 * (r.importance ?? 0) + ((r.place_rank ?? 0) >= 26 ? 0.1 : 0));
    return { ...p, label: r.display_name ?? text, confidence, source: 'nominatim' };
  }
  return null;
}

// Import dinámico: los tests unitarios con caché inyectada no necesitan DB.
export const defaultGeocodeCache: GeocodeCache = {
  async get(key) {
    const [{ db }, { geocodeCache }, { eq }] = await Promise.all([
      import('@/src/db/client'),
      import('@/src/db/schema'),
      import('drizzle-orm'),
    ]);
    const [row] = await db.select().from(geocodeCache).where(eq(geocodeCache.query, key)).limit(1);
    return row ? (row.result as GeocodeResult) : null;
  },
  async set(key, r) {
    const [{ db }, { geocodeCache }] = await Promise.all([import('@/src/db/client'), import('@/src/db/schema')]);
    await db
      .insert(geocodeCache)
      .values({ query: key, result: r })
      .onConflictDoUpdate({ target: geocodeCache.query, set: { result: r } });
  },
};

export async function geocode(text: string, deps: GeocodeDeps = {}): Promise<GeocodeResult | null> {
  const key = normalizeQuery(text);
  if (!key) return null;
  const f = deps.fetch ?? fetch;
  const cache = deps.cache ?? defaultGeocodeCache;
  const timeoutMs = deps.timeoutMs ?? FETCH_TIMEOUT_MS;

  try {
    const hit = await cache.get(key);
    if (hit) return { ...hit, source: 'cache' };
  } catch (e) {
    warn('lectura de caché falló', e);
  }

  let result: GeocodeResult | null = null;
  const googleKey = deps.googleKey === undefined ? env.GOOGLE_MAPS_KEY : deps.googleKey;
  if (googleKey) {
    try {
      result = await googleLookup(text.trim(), googleKey, f, timeoutMs);
    } catch (e) {
      warn('Google falló, uso Nominatim', e);
    }
  }
  if (!result) {
    try {
      result = await nominatimLookup(
        text.trim(),
        f,
        deps.userAgent ?? env.NOMINATIM_USER_AGENT,
        deps.nominatimGate ?? defaultGate,
        timeoutMs,
      );
    } catch (e) {
      warn('Nominatim falló', e);
    }
  }

  if (result) {
    try {
      await cache.set(key, result);
    } catch (e) {
      warn('escritura de caché falló', e);
    }
  }
  return result;
}
