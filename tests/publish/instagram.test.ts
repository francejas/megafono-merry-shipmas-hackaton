import { describe, expect, it, vi } from 'vitest';
import { buildInstagramCaption } from '@/src/domain/texts';
import { InstagramError, InstagramTimeoutError, getContainerStatus, getPermalink, isTransientInstagram, publishToInstagram } from '@/src/publish/instagram';
import { INSTAGRAM_QUEUE_OPTIONS } from '@/src/jobs/boss';
import { STALE_AFTER_MS } from '@/src/publish/stale';

interface Call {
  method: string;
  url: string;
  headers: Record<string, string>;
  body: Record<string, unknown> | null;
}

/** fetch simulado: cada POST /media devuelve un id nuevo, el status_code sale de `statuses` (en orden). */
function makeFetch(opts: { statuses?: string[]; failOn?: (c: Call) => Response | null } = {}) {
  const calls: Call[] = [];
  let n = 0;
  const statuses = [...(opts.statuses ?? [])];
  const fn = vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
    const call: Call = {
      method: init?.method ?? 'GET',
      url: String(input),
      headers: (init?.headers ?? {}) as Record<string, string>,
      body: init?.body ? (JSON.parse(String(init.body)) as Record<string, unknown>) : null,
    };
    calls.push(call);
    const forced = opts.failOn?.(call);
    if (forced) return forced;
    if (call.method === 'POST' && call.url.endsWith('/media')) return Response.json({ id: `c${++n}` });
    if (call.method === 'POST' && call.url.endsWith('/media_publish')) return Response.json({ id: 'm1' });
    if (call.url.includes('fields=status_code')) return Response.json({ status_code: statuses.shift() ?? 'FINISHED' });
    if (call.url.includes('fields=permalink')) return Response.json({ permalink: 'https://www.instagram.com/p/abc/' });
    return Response.json({ error: { message: 'inesperado' } }, { status: 500 });
  });
  const posts = (suffix: string) => calls.filter((c) => c.method === 'POST' && c.url.endsWith(suffix));
  return { fn: fn as unknown as typeof fetch, calls, posts };
}

const deps = (fetchFn: typeof fetch) => ({
  fetch: fetchFn,
  sleep: async () => {},
  userId: 'ig-user',
  token: 'SECRETO',
  version: 'v27.0',
});

describe('publishToInstagram', () => {
  it('un post hace 1 creación y 1 publicación', async () => {
    const f = makeFetch();
    const out = await publishToInstagram({ format: 'post', imageUrls: ['https://x/1.jpg'], caption: 'hola' }, deps(f.fn));
    expect(out).toEqual({ mediaId: 'm1' });
    expect(f.posts('/media')).toHaveLength(1);
    expect(f.posts('/media_publish')).toHaveLength(1);
    expect(f.posts('/media')[0]!.url).toBe('https://graph.instagram.com/v27.0/ig-user/media');
    expect(f.posts('/media')[0]!.body).toMatchObject({ image_url: 'https://x/1.jpg', caption: 'hola' });
    expect(f.posts('/media_publish')[0]!.body).toEqual({ creation_id: 'c1' });
  });

  it('manda el token por header y nunca en la URL', async () => {
    const f = makeFetch();
    await publishToInstagram({ format: 'post', imageUrls: ['https://x/1.jpg'], caption: 'hola' }, deps(f.fn));
    for (const c of f.calls) {
      expect(c.headers.Authorization).toBe('Bearer SECRETO');
      expect(c.url).not.toContain('SECRETO');
    }
  });

  it('un carrusel de 3 fotos hace 3 hijos, 1 padre y 1 publicación', async () => {
    const f = makeFetch();
    await publishToInstagram(
      { format: 'carousel', imageUrls: ['https://x/1.jpg', 'https://x/2.jpg', 'https://x/3.jpg'], caption: 'hola' },
      deps(f.fn),
    );
    const creations = f.posts('/media');
    expect(creations).toHaveLength(4);
    expect(creations.slice(0, 3).every((c) => c.body!.is_carousel_item === true)).toBe(true);
    expect(creations.slice(0, 3).every((c) => c.body!.caption === undefined)).toBe(true);
    expect(creations[3]!.body).toMatchObject({ media_type: 'CAROUSEL', children: 'c1,c2,c3', caption: 'hola' });
    expect(f.posts('/media_publish')).toHaveLength(1);
    expect(f.posts('/media_publish')[0]!.body).toEqual({ creation_id: 'c4' });
  });

  it('una historia usa media_type=STORIES y no manda descripción', async () => {
    const f = makeFetch();
    await publishToInstagram({ format: 'story', imageUrls: ['https://x/1.jpg'], caption: 'hola' }, deps(f.fn));
    expect(f.posts('/media')[0]!.body).toMatchObject({ media_type: 'STORIES', image_url: 'https://x/1.jpg' });
    expect(f.posts('/media')[0]!.body).not.toHaveProperty('caption');
  });

  it('un error de la Graph API sale como InstagramError con el mensaje de Meta, sin el token', async () => {
    const f = makeFetch({
      failOn: (c) =>
        c.url.endsWith('/media')
          ? Response.json({ error: { message: 'Invalid image', code: 9004, error_subcode: 2207052 } }, { status: 400 })
          : null,
    });
    const err = await publishToInstagram({ format: 'post', imageUrls: ['https://x/1.jpg'], caption: 'a' }, deps(f.fn)).catch(
      (e: unknown) => e,
    );
    expect(err).toBeInstanceOf(InstagramError);
    const ig = err as InstagramError;
    expect(ig.message).toContain('Invalid image');
    expect(ig.message).not.toContain('SECRETO');
    expect(ig).toMatchObject({ status: 400, code: 9004, subcode: 2207052 });
  });

  it('la descripción enviada tiene 2.200 caracteres o menos', async () => {
    const caption = buildInstagramCaption(
      {
        category: 'robo',
        subtype: 'moto',
        summary: 'Robo de moto en la zona',
        zone: 'Güemes',
        originalText: 'x'.repeat(5000),
        originalConsent: 'with_name',
        hashtags: ['MarDelPlata', 'Alerta'],
      },
      'https://alertas.example/r/1',
    );
    const f = makeFetch();
    await publishToInstagram({ format: 'post', imageUrls: ['https://x/1.jpg'], caption }, deps(f.fn));
    expect((f.posts('/media')[0]!.body!.caption as string).length).toBeLessThanOrEqual(2200);
  });

  it('rechaza una descripción de más de 2.200 caracteres sin llamar a Meta', async () => {
    const f = makeFetch();
    await expect(
      publishToInstagram({ format: 'post', imageUrls: ['https://x/1.jpg'], caption: 'x'.repeat(2201) }, deps(f.fn)),
    ).rejects.toBeInstanceOf(InstagramError);
    expect(f.calls).toHaveLength(0);
  });

  it('un contenedor en ERROR falla sin publicar', async () => {
    const f = makeFetch({ statuses: ['IN_PROGRESS', 'ERROR'] });
    await expect(
      publishToInstagram({ format: 'post', imageUrls: ['https://x/1.jpg'], caption: 'a' }, deps(f.fn)),
    ).rejects.toThrow(/ERROR/);
    expect(f.posts('/media_publish')).toHaveLength(0);
  });

  it('un contenedor EXPIRED falla sin publicar', async () => {
    const f = makeFetch({ statuses: ['EXPIRED'] });
    await expect(
      publishToInstagram({ format: 'post', imageUrls: ['https://x/1.jpg'], caption: 'a' }, deps(f.fn)),
    ).rejects.toThrow(/EXPIRED/);
    expect(f.posts('/media_publish')).toHaveLength(0);
  });

  it('el polling espera cada 2 s y corta a los 60 s', async () => {
    const f = makeFetch({ statuses: Array(100).fill('IN_PROGRESS') });
    const sleep = vi.fn(async () => {});
    await expect(
      publishToInstagram({ format: 'post', imageUrls: ['https://x/1.jpg'], caption: 'a' }, { ...deps(f.fn), sleep }),
    ).rejects.toThrow(/tiempo/);
    expect(sleep).toHaveBeenCalledWith(2000);
    expect(sleep).toHaveBeenCalledTimes(30);
    expect(f.posts('/media_publish')).toHaveLength(0);
  });

  it('avisa el contenedor creado antes de esperar y puede retomar uno existente', async () => {
    const f = makeFetch();
    const onContainer = vi.fn(async () => {});
    await publishToInstagram({ format: 'post', imageUrls: ['https://x/1.jpg'], caption: 'a' }, { ...deps(f.fn), onContainer });
    expect(onContainer).toHaveBeenCalledWith('c1');

    const g = makeFetch();
    await publishToInstagram(
      { format: 'post', imageUrls: ['https://x/1.jpg'], caption: 'a', resumeContainerId: 'c9' },
      deps(g.fn),
    );
    expect(g.posts('/media')).toHaveLength(0);
    expect(g.posts('/media_publish')[0]!.body).toEqual({ creation_id: 'c9' });
  });

  it('un carrusel con menos de 2 o más de 10 imágenes se rechaza', async () => {
    const f = makeFetch();
    const urls = (n: number) => Array.from({ length: n }, (_, i) => `https://x/${i}.jpg`);
    await expect(publishToInstagram({ format: 'carousel', imageUrls: urls(1), caption: 'a' }, deps(f.fn))).rejects.toThrow();
    await expect(publishToInstagram({ format: 'carousel', imageUrls: urls(11), caption: 'a' }, deps(f.fn))).rejects.toThrow();
    expect(f.calls).toHaveLength(0);
  });
});

describe('getPermalink', () => {
  it('lee el permalink del media publicado', async () => {
    const f = makeFetch();
    expect(await getPermalink('m1', deps(f.fn))).toBe('https://www.instagram.com/p/abc/');
  });
});

describe('timeouts de la Graph API (A-2)', () => {
  // fetch que nunca responde salvo que lo aborten (como el fetch real con `signal`).
  const hang = vi.fn(
    (_input: string | URL | Request, init?: RequestInit) =>
      new Promise<Response>((_, reject) => init?.signal?.addEventListener('abort', () => reject(init.signal!.reason))),
  ) as unknown as typeof fetch;

  it('una llamada colgada se corta y da un error transitorio', async () => {
    const err = await getContainerStatus('c1', { ...deps(hang), timeoutMs: 20 }).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(InstagramTimeoutError);
    expect(err).toBeInstanceOf(InstagramError);
    expect(isTransientInstagram(err)).toBe(true);
    expect(String((err as Error).message)).not.toContain('SECRETO');
  });

  it('cada llamada lleva un timeout de 30 s', async () => {
    const spy = vi.spyOn(AbortSignal, 'timeout');
    const f = makeFetch();
    await publishToInstagram({ format: 'post', imageUrls: ['https://x/1.jpg'], caption: 'a' }, deps(f.fn));
    expect(spy.mock.calls.length).toBeGreaterThan(0);
    expect(spy.mock.calls.every((c) => c[0] === 30_000)).toBe(true);
    expect(f.calls.length).toBe(spy.mock.calls.length);
    spy.mockRestore();
  });

  it('la cola tiene un expireInSeconds explícito, por debajo del umbral de publicación trabada', () => {
    expect(INSTAGRAM_QUEUE_OPTIONS.expireInSeconds).toBeGreaterThanOrEqual(600);
    expect(INSTAGRAM_QUEUE_OPTIONS.expireInSeconds * 1000).toBeLessThan(STALE_AFTER_MS);
  });
});
