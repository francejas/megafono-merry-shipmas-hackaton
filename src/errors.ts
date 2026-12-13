/**
 * Resumen de un error que es seguro loguear. Un error de query de Drizzle lleva el SQL y los params en el
 * `message` (acá serían las credenciales de Baileys o el QR), así que NUNCA se usa `message` ni `String(err)`:
 * solo el nombre y, si hay, el código (Postgres, HTTP o de Baileys).
 */
export function describeError(err: unknown): string {
  if (!(err instanceof Error)) return typeof err;
  const cause = (err as { cause?: unknown }).cause;
  const pick = (o: unknown): string | number | undefined => {
    const x = o as { code?: unknown; statusCode?: unknown; output?: { statusCode?: unknown } } | null | undefined;
    for (const v of [x?.code, x?.statusCode, x?.output?.statusCode]) if (typeof v === 'string' || typeof v === 'number') return v;
    return undefined;
  };
  const code = pick(err) ?? pick(cause);
  return code === undefined ? err.name : `${err.name} (${code})`;
}

/** Error propio, sin `cause` ni params, para relanzar desde el almacén de credenciales. */
export class AuthStoreError extends Error {
  constructor(what: string, original: unknown) {
    super(`baileys_auth: falló ${what} [${describeError(original)}]`);
    this.name = 'AuthStoreError';
  }
}

const NETWORK_CODES = /^(ECONNRESET|ECONNREFUSED|ETIMEDOUT|ENOTFOUND|EAI_AGAIN|UND_ERR_.*)$/;

/** Falla de red de fetch (undici): `TypeError: fetch failed` o una causa con código de red. Un TypeError cualquiera es un bug. */
export function isNetworkError(err: unknown): boolean {
  if (!(err instanceof Error)) return false;
  if (err instanceof TypeError && err.message === 'fetch failed') return true;
  const code = (err.cause as { code?: unknown } | undefined)?.code;
  return typeof code === 'string' && NETWORK_CODES.test(code);
}
