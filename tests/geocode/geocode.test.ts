import { describe, expect, it, vi } from 'vitest';
import { createGate, geocode, normalizeQuery, type GeocodeDeps, type GeocodeResult } from '@/src/geocode/geocode';

const MDP = { latitude: -38.0, longitude: -57.55 };
const googleOk = (loc = MDP) => ({
  results: [{ location: loc, granularity: 'ROOFTOP', formattedAddress: 'Independencia 1000, Mar del Plata' }],
});
const nominatimOk = (lat = -38.01, lon = -57.54) => [
  { lat: String(lat), lon: String(lon), display_name: 'Hospital Materno, Mar del Plata', importance: 0.5, place_rank: 30 },
];

function json(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
}

function memCache() {
  const m = new Map<string, GeocodeResult>();
  return {
    m,
    get: async (k: string) => m.get(k) ?? null,
    set: async (k: string, r: GeocodeResult) => void m.set(k, r),
  };
}

/** Pedidos hechos con el fetch falso. */
const fetchCalls = (d: GeocodeDeps) =>
  vi.mocked(d.fetch!).mock.calls as [url: string, init: { headers: Record<string, string> }][];

// Reloj falso: sleep avanza el tiempo sin esperar.
function fakeClock() {
  let t = 1_000_000;
  return { now: () => t, sleep: async (ms: number) => void (t += ms) };
}

function deps(fetchImpl: (url: string, init?: RequestInit) => Promise<Response>, extra: Partial<GeocodeDeps> = {}): GeocodeDeps {
  const clock = fakeClock();
  return {
    fetch: vi.fn(fetchImpl) as unknown as typeof fetch,
    cache: memCache(),
    googleKey: 'demo-key',
    nominatimGate: createGate(1000, clock),
    ...extra,
  };
}

const isGoogle = (u: string) => u.includes('geocode.googleapis.com');

describe('geocode', () => {
  it('usa Google si devuelve un punto dentro de Mar del Plata', async () => {
    const d = deps(async () => json(googleOk()));
    const r = await geocode('Independencia y Luro', d);
    expect(r).toMatchObject({ lat: MDP.latitude, lng: MDP.longitude, source: 'google', label: 'Independencia 1000, Mar del Plata' });
    expect(r!.confidence).toBeGreaterThan(0.9);
  });

  it('arma el pedido a Google: ruta con el texto codificado, header de clave y sesgo a MDP', async () => {
    const d = deps(async () => json(googleOk()));
    await geocode('Independencia y Luro', d);
    const [url, init] = fetchCalls(d)[0]!;
    const u = new URL(String(url));
    expect(u.origin + u.pathname).toBe(
      'https://geocode.googleapis.com/v4/geocode/address/' +
        encodeURIComponent('Independencia y Luro, Mar del Plata, Buenos Aires'),
    );
    expect(init.headers['X-Goog-Api-Key']).toBe('demo-key');
    expect(u.searchParams.get('regionCode')).toBe('AR');
    expect(u.searchParams.get('languageCode')).toBe('es');
    expect(u.searchParams.get('locationBias.rectangle.low.latitude')).toBe('-38.2');
    expect(u.searchParams.get('locationBias.rectangle.low.longitude')).toBe('-57.8');
    expect(u.searchParams.get('locationBias.rectangle.high.latitude')).toBe('-37.85');
    expect(u.searchParams.get('locationBias.rectangle.high.longitude')).toBe('-57.45');
    expect(u.searchParams.has('key')).toBe(false);
  });

  it('pasa a Nominatim si Google no devuelve nada', async () => {
    const d = deps(async (u) => (isGoogle(u) ? json({}) : json(nominatimOk())));
    const r = await geocode('frente al Hospital Materno', d);
    expect(r).toMatchObject({ source: 'nominatim', label: 'Hospital Materno, Mar del Plata' });
    expect(r!.confidence).toBeGreaterThan(0);
    expect(r!.confidence).toBeLessThanOrEqual(1);
  });

  it('descarta los resultados fuera de MDP_BOUNDS', async () => {
    const d = deps(async (u) =>
      isGoogle(u) ? json(googleOk({ latitude: -34.6, longitude: -58.4 })) : json(nominatimOk(-34.6, -58.4)),
    );
    expect(await geocode('Corrientes y Callao', d)).toBeNull();
  });

  it('el segundo pedido con el mismo texto sale de la caché, sin fetch', async () => {
    const d = deps(async () => json(googleOk()));
    await geocode('Independencia y Luro', d);
    const calls = fetchCalls(d).length;
    const r = await geocode('  independencia   Y LURO ', d);
    expect(r).toMatchObject({ source: 'cache', lat: MDP.latitude });
    expect(fetchCalls(d).length).toBe(calls);
  });

  it('dos pedidos seguidos a Nominatim se separan por 1 s o más', async () => {
    const clock = fakeClock();
    const times: number[] = [];
    const d = deps(
      async () => {
        times.push(clock.now());
        return json(nominatimOk());
      },
      { googleKey: null, cache: memCache(), nominatimGate: createGate(1000, clock) },
    );
    await Promise.all([geocode('calle uno', d), geocode('calle dos', d)]);
    expect(times).toHaveLength(2);
    expect(times[1] - times[0]).toBeGreaterThanOrEqual(1000);
  });

  it('sin clave de Google llama directo a Nominatim con User-Agent y bounded=1', async () => {
    const d = deps(async () => json(nominatimOk()), { googleKey: null, userAgent: 'test-agent/1.0' });
    const r = await geocode('Luro 100', d);
    expect(r?.source).toBe('nominatim');
    const calls = fetchCalls(d);
    expect(calls).toHaveLength(1);
    const [url, init] = calls[0]!;
    expect(String(url)).toContain('nominatim.openstreetmap.org/search');
    const u = new URL(String(url));
    expect(u.searchParams.get('bounded')).toBe('1');
    expect(u.searchParams.get('viewbox')).toBe('-57.8,-37.85,-57.45,-38.2');
    expect(u.searchParams.get('countrycodes')).toBe('ar');
    expect(init.headers['User-Agent']).toBe('test-agent/1.0');
  });

  it('Google con HTTP 500 cae a Nominatim', async () => {
    const d = deps(async (u) => (isGoogle(u) ? json({ error: 'x' }, 500) : json(nominatimOk())));
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const r = await geocode('Luro 100', d);
    expect(r?.source).toBe('nominatim');
    expect(warn).toHaveBeenCalled();
    warn.mockRestore();
  });

  it('si ambos proveedores fallan devuelve null sin lanzar y no cachea', async () => {
    const cache = memCache();
    const d = deps(async () => {
      throw new Error('red caída');
    }, { cache });
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    expect(await geocode('Luro 100', d)).toBeNull();
    expect(cache.m.size).toBe(0);
    warn.mockRestore();
  });

  it('normalizeQuery pasa a minúsculas, recorta y colapsa espacios', () => {
    expect(normalizeQuery('  Independencia   y  LURO ')).toBe('independencia y luro');
  });

  it('Google colgado se corta por timeout y sigue con Nominatim; Nominatim colgado da null', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    // fetch que nunca responde salvo que lo aborten (como el fetch real con `signal`).
    const hang = (_url: string, init?: RequestInit) =>
      new Promise<Response>((_, reject) => init?.signal?.addEventListener('abort', () => reject(init.signal!.reason)));
    const d = deps(async (url, init) => (isGoogle(url) ? hang(url, init) : json(nominatimOk())), { timeoutMs: 20 });
    expect(await geocode('Hospital Materno', d)).toMatchObject({ source: 'nominatim' });
    const all = deps(hang, { timeoutMs: 20 });
    expect(await geocode('Otro lugar', all)).toBeNull();
    vi.restoreAllMocks();
  });

  describe('esquinas ("A y B")', () => {
    const route = { location: { latitude: -37.9595, longitude: -57.5544 }, types: ['route'], granularity: 'GEOMETRIC_CENTER', formattedAddress: 'Marcos Sastre, Mar del Plata' };
    const corner = { location: { latitude: -37.9634, longitude: -57.5576 }, types: ['intersection'], granularity: 'GEOMETRIC_CENTER', formattedAddress: 'Marcos Sastre & Av. Constitución, Mar del Plata' };
    const queried = (d: GeocodeDeps) =>
      ((d.fetch as unknown as ReturnType<typeof vi.fn>).mock.calls as [string][]).map(([u]) =>
        decodeURIComponent(new URL(u).pathname.split('/').pop()!).replace(', Mar del Plata, Buenos Aires', ''),
      );

    it('si Google devuelve la calle y no la esquina, reintenta con "Avenida" y usa la intersección', async () => {
      const d = deps(async (u) => json({ results: [decodeURIComponent(u).includes('Avenida Constitución') ? corner : route] }));
      const r = await geocode('Constitución y Marco Sastre', d);
      expect(r).toMatchObject({ lat: -37.9634, lng: -57.5576, label: 'Marcos Sastre & Av. Constitución, Mar del Plata' });
      expect(queried(d)).toEqual(['Constitución y Marco Sastre', 'Avenida Constitución y Marco Sastre']);
    });

    it('prueba "Avenida" también en la segunda calle', async () => {
      const d = deps(async (u) => json({ results: [decodeURIComponent(u).includes('y Avenida Constitución') ? corner : route] }));
      const r = await geocode('Marcos Sastre y Constitución', d);
      expect(r?.lat).toBe(-37.9634);
      expect(queried(d)).toEqual(['Marcos Sastre y Constitución', 'Avenida Marcos Sastre y Constitución', 'Marcos Sastre y Avenida Constitución']);
    });

    it('si la primera respuesta ya es la intersección, no hace más pedidos', async () => {
      const d = deps(async () => json({ results: [corner] }));
      await geocode('Constitución y Marcos Sastre', d);
      expect(queried(d)).toHaveLength(1);
    });

    it('si ninguna variante da la intersección, usa el primer resultado como antes', async () => {
      const d = deps(async () => json({ results: [route] }));
      const r = await geocode('Constitución y Marco Sastre', d);
      expect(r).toMatchObject({ lat: -37.9595, source: 'google' });
      expect(queried(d)).toHaveLength(3);
    });

    it('no agrega "Avenida" a una calle que ya dice av., avenida, calle, diagonal o boulevard', async () => {
      const d = deps(async () => json({ results: [route] }));
      await geocode('Av. Colón y Diagonal Pueyrredón', d);
      expect(queried(d)).toEqual(['Av. Colón y Diagonal Pueyrredón']);
    });

    it('un texto que no es esquina hace un solo pedido', async () => {
      const d = deps(async () => json({ results: [route] }));
      await geocode('Luro 100', d);
      expect(queried(d)).toHaveLength(1);
    });
  });

  it('cada llamada lleva un timeout de 10 s', async () => {
    const spy = vi.spyOn(AbortSignal, 'timeout');
    const d = deps(async (url) => (isGoogle(url) ? json({ results: [] }) : json(nominatimOk())));
    await geocode('Hospital Materno', d);
    expect(spy.mock.calls).toEqual([[10_000], [10_000]]);
    const calls = (d.fetch as unknown as ReturnType<typeof vi.fn>).mock.calls as [string, RequestInit][];
    expect(calls.every(([, init]) => init.signal instanceof AbortSignal)).toBe(true);
    spy.mockRestore();
  });
});

