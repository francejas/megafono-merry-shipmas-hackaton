/**
 * Hosts que `next dev` acepta además de localhost (`allowedDevOrigins` en next.config.ts).
 * Next 16 bloquea los recursos de desarrollo pedidos desde otro origen, y por el túnel de ngrok la
 * página no hidrata: el mapa se queda en "Cargando mapa…". Se habilita solo el host de PUBLIC_BASE_URL.
 * Docs: node_modules/next/dist/docs/app/api-reference/config/next-config-js/allowedDevOrigins.md
 */
export function devOriginsFrom(publicBaseUrl: string | undefined): string[] {
  if (!publicBaseUrl) return [];
  let hostname: string;
  try {
    hostname = new URL(publicBaseUrl).hostname;
  } catch {
    return [];
  }
  return hostname === 'localhost' || hostname === '127.0.0.1' ? [] : [hostname];
}
