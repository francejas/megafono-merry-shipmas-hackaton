/**
 * Resumen de un error que es seguro loguear. Un error de query de Drizzle lleva el SQL y los params en el
 * `message` (acá serían las credenciales de Baileys o el QR), así que NUNCA se usa `message` ni `String(err)`:
 * solo el nombre y, si hay, el código (Postgres, HTTP o de Baileys). pg-boss emite objetos comunes en vez de
 * `Error`: de esos también se lee el código.
 */
export function describeError(err: unknown): string {
  const pick = (o: unknown): string | number | undefined => {
    const x = o as { code?: unknown; status?: unknown; statusCode?: unknown; output?: { statusCode?: unknown } } | null | undefined;
    if (typeof x?.code === 'string') return x.code;
    return [x?.code, x?.status, x?.statusCode, x?.output?.statusCode].find((v) => typeof v === 'number');
  };
  const name = err instanceof Error ? err.name : typeof err;
  const code = pick(err) ?? pick((err as { cause?: unknown } | null | undefined)?.cause);
  return code === undefined ? name : `${name} (${code})`;
}

/** Error propio, sin `cause` ni params, para relanzar desde el almacén de credenciales. */
export class AuthStoreError extends Error {
  constructor(what: string, original: unknown) {
    super(`baileys_auth: falló ${what} [${describeError(original)}]`);
    this.name = 'AuthStoreError';
  }
}

const NETWORK_CODES = /^(ECONNRESET|ECONNREFUSED|ETIMEDOUT|ENOTFOUND|EAI_AGAIN|UND_ERR_.*)$/;

/**
 * Falla de red de fetch (undici): `TypeError: fetch failed`, una causa con código de red, o una llamada cortada
 * por su tope de tiempo. Un TypeError cualquiera es un bug.
 */
export function isNetworkError(err: unknown): boolean {
  if (!(err instanceof Error)) return false;
  if (err.name === 'TimeoutError' || err.name === 'AbortError') return true;
  if (err instanceof TypeError && err.message === 'fetch failed') return true;
  const code = (err.cause as { code?: unknown } | undefined)?.code;
  return typeof code === 'string' && NETWORK_CODES.test(code);
}
