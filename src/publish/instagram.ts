import { env, requireEnv } from '@/src/config/env';
import { CAPTION_MAX, CAROUSEL_MAX, CAROUSEL_MIN } from '@/src/domain/texts';

export { CAPTION_MAX, CAROUSEL_MAX, CAROUSEL_MIN };

/*
 * Cliente mínimo de Instagram content publishing ("Instagram API with Instagram Login", graph.instagram.com).
 * Docs: https://developers.facebook.com/docs/instagram-platform/content-publishing
 *       https://developers.facebook.com/docs/instagram-platform/reference/instagram-media
 * Flujo: POST /{ig-user-id}/media (contenedor) -> GET /{container-id}?fields=status_code hasta FINISHED
 *        -> POST /{ig-user-id}/media_publish { creation_id }. El token va en `Authorization: Bearer`,
 * nunca en la URL, así no se filtra a logs ni a mensajes de error.
 */

export type InstagramFormat = 'post' | 'carousel' | 'story';

export interface PublishArgs {
  format: InstagramFormat;
  imageUrls: string[];
  caption: string;
  /** Contenedor ya creado (reintento del trabajo): se salta la creación y sigue desde el polling. */
  resumeContainerId?: string;
}

export interface InstagramDeps {
  fetch?: typeof fetch;
  sleep?: (ms: number) => Promise<void>;
  userId?: string;
  token?: string;
  version?: string;
  /** Se llama con el id del contenedor final (el padre en un carrusel) antes de esperarlo y publicarlo. */
  onContainer?: (containerId: string) => Promise<void>;
  /** Para tests: tope de cada llamada a la Graph API (por defecto CALL_TIMEOUT_MS). */
  timeoutMs?: number;
}

const POLL_INTERVAL_MS = 2000;
const POLL_MAX_MS = 60_000;
/**
 * Tope de cada llamada a la Graph API (A-2). Con este tope y la espera de cada contenedor acotada por reloj
 * (60 s + una llamada), el peor caso de un trabajo es un carrusel de 10: 10 creaciones (300 s) + la espera
 * compartida de los hijos (90 s) + el padre (30 s + 90 s) + publicar y leer el permalink (60 s) ≈ 10 min.
 * La cola usa `expireInSeconds` 900 (ver INSTAGRAM_QUEUE_OPTIONS).
 */
export const CALL_TIMEOUT_MS = 30_000;

/** Error de la Graph API: lleva el mensaje de Meta, nunca el token. `status` 0 = no hubo respuesta. */
export class InstagramError extends Error {
  constructor(
    message: string,
    readonly status = 0,
    readonly code?: number,
    readonly subcode?: number,
  ) {
    super(message);
    this.name = 'InstagramError';
  }
}

/** Meta no respondió dentro de CALL_TIMEOUT_MS. Transitorio: el reintento retoma desde el contenedor guardado. */
export class InstagramTimeoutError extends InstagramError {
  constructor(what: string) {
    super(`Instagram no respondió a tiempo (${what})`);
    this.name = 'InstagramTimeoutError';
  }
}

/** Fallos que conviene reintentar: 429, 5xx y timeouts de Meta. La red la detecta el llamador (isTransient). */
export function isTransientInstagram(err: unknown): boolean {
  if (err instanceof InstagramTimeoutError) return true;
  return err instanceof InstagramError && (err.status === 429 || err.status >= 500);
}

interface Ctx {
  doFetch: typeof fetch;
  sleep: (ms: number) => Promise<void>;
  userId: string;
  token: string;
  base: string;
  timeoutMs: number;
}

function ctxOf(deps: InstagramDeps): Ctx {
  return {
    doFetch: deps.fetch ?? fetch,
    sleep: deps.sleep ?? ((ms) => new Promise((r) => setTimeout(r, ms))),
    userId: deps.userId ?? requireEnv('IG_USER_ID'),
    token: deps.token ?? requireEnv('IG_ACCESS_TOKEN'),
    base: `https://graph.instagram.com/${deps.version ?? env.IG_GRAPH_VERSION}`,
    timeoutMs: deps.timeoutMs ?? CALL_TIMEOUT_MS,
  };
}

const isTimeout = (err: unknown) => err instanceof Error && (err.name === 'TimeoutError' || err.name === 'AbortError');

async function call<T>(ctx: Ctx, path: string, what: string, body?: Record<string, unknown>): Promise<T> {
  try {
    return await rawCall<T>(ctx, path, what, body);
  } catch (err) {
    if (isTimeout(err)) throw new InstagramTimeoutError(what);
    throw err;
  }
}

async function rawCall<T>(ctx: Ctx, path: string, what: string, body?: Record<string, unknown>): Promise<T> {
  // El tope cubre también la lectura del cuerpo: una respuesta que se corta a mitad no cuelga el trabajo.
  const res = await ctx.doFetch(`${ctx.base}/${path}`, {
    method: body ? 'POST' : 'GET',
    headers: { Authorization: `Bearer ${ctx.token}`, ...(body ? { 'Content-Type': 'application/json' } : {}) },
    ...(body ? { body: JSON.stringify(body) } : {}),
    signal: AbortSignal.timeout(ctx.timeoutMs),
  });
  if (!res.ok) {
    let e: { message?: string; code?: number; error_subcode?: number } = {};
    try {
      e = ((await res.json()) as { error?: typeof e }).error ?? {};
    } catch {
      // cuerpo no JSON: alcanza con el status
    }
    const extra = [e.code !== undefined ? `code ${e.code}` : '', e.error_subcode !== undefined ? `subcode ${e.error_subcode}` : '']
      .filter(Boolean)
      .join(', ');
    throw new InstagramError(
      `Instagram ${what} falló (${res.status})${e.message ? `: ${e.message}` : ''}${extra ? ` [${extra}]` : ''}`,
      res.status,
      e.code,
      e.error_subcode,
    );
  }
  return (await res.json()) as T;
}

/** Estado del contenedor: IN_PROGRESS, FINISHED, PUBLISHED, ERROR o EXPIRED. */
export async function getContainerStatus(containerId: string, deps: InstagramDeps = {}): Promise<string> {
  const ctx = ctxOf(deps);
  const out = await call<{ status_code?: string }>(
    ctx,
    `${encodeURIComponent(containerId)}?fields=status_code`,
    'consulta del contenedor',
  );
  return out.status_code ?? 'UNKNOWN';
}

export async function getPermalink(mediaId: string, deps: InstagramDeps = {}): Promise<string | undefined> {
  const ctx = ctxOf(deps);
  const out = await call<{ permalink?: string }>(ctx, `${encodeURIComponent(mediaId)}?fields=permalink`, 'consulta del permalink');
  return out.permalink;
}

/** Espera el contenedor: hasta 60 s contando las pausas, y nunca más allá de `deadline` (reloj real). */
async function waitFinished(ctx: Ctx, containerId: string, deadline = Date.now() + POLL_MAX_MS): Promise<void> {
  for (let waited = 0; waited <= POLL_MAX_MS && Date.now() <= deadline; waited += POLL_INTERVAL_MS) {
    const out = await call<{ status_code?: string }>(
      ctx,
      `${encodeURIComponent(containerId)}?fields=status_code`,
      'consulta del contenedor',
    );
    const status = out.status_code;
    if (status === 'FINISHED' || status === 'PUBLISHED') return;
    if (status === 'ERROR' || status === 'EXPIRED') {
      throw new InstagramError(`Instagram no pudo procesar el contenedor (${status})`);
    }
    if (waited < POLL_MAX_MS) await ctx.sleep(POLL_INTERVAL_MS);
  }
  throw new InstagramError('Instagram no terminó de procesar el contenedor a tiempo (se esperó 60 s)');
}

async function createContainer(ctx: Ctx, args: PublishArgs): Promise<string> {
  const { format, imageUrls, caption } = args;
  if (format === 'carousel') {
    const children: string[] = [];
    for (const url of imageUrls) {
      const child = await call<{ id: string }>(ctx, `${ctx.userId}/media`, 'creación del ítem del carrusel', {
        image_url: url,
        is_carousel_item: true,
      });
      children.push(child.id);
    }
    // Una sola espera compartida para todos los hijos: el peor caso no crece con la cantidad de fotos.
    const deadline = Date.now() + POLL_MAX_MS;
    for (const id of children) await waitFinished(ctx, id, deadline);
    const parent = await call<{ id: string }>(ctx, `${ctx.userId}/media`, 'creación del carrusel', {
      media_type: 'CAROUSEL',
      children: children.join(','),
      caption,
    });
    return parent.id;
  }
  // Las historias no llevan descripción.
  const body: Record<string, unknown> =
    format === 'story' ? { media_type: 'STORIES', image_url: imageUrls[0] } : { image_url: imageUrls[0], caption };
  const out = await call<{ id: string }>(ctx, `${ctx.userId}/media`, 'creación del contenedor', body);
  return out.id;
}

/** Publica un post, carrusel (2 a 10 imágenes) o historia. Devuelve el id del media publicado. */
export async function publishToInstagram(args: PublishArgs, deps: InstagramDeps = {}): Promise<{ mediaId: string }> {
  const { format, imageUrls, caption } = args;
  if (caption.length > CAPTION_MAX) throw new InstagramError(`La descripción supera los ${CAPTION_MAX} caracteres`);
  if (format === 'carousel' && (imageUrls.length < CAROUSEL_MIN || imageUrls.length > CAROUSEL_MAX)) {
    throw new InstagramError(`Un carrusel lleva entre ${CAROUSEL_MIN} y ${CAROUSEL_MAX} imágenes`);
  }
  if (format !== 'carousel' && imageUrls.length < 1) throw new InstagramError('Falta la imagen');

  const ctx = ctxOf(deps);
  let containerId = args.resumeContainerId;
  if (!containerId) {
    containerId = await createContainer(ctx, args);
    await deps.onContainer?.(containerId);
  }
  await waitFinished(ctx, containerId);
  const out = await call<{ id: string }>(ctx, `${ctx.userId}/media_publish`, 'publicación', { creation_id: containerId });
  return { mediaId: out.id };
}
