export type LatLng = { lat: number; lng: number };

export const MDP_BOUNDS = { south: -38.2, west: -57.8, north: -37.85, east: -57.45 };

const EARTH_RADIUS_M = 6_371_000;
const rad = (d: number) => (d * Math.PI) / 180;

export function haversineMeters(a: LatLng, b: LatLng): number {
  const dLat = rad(b.lat - a.lat);
  const dLng = rad(b.lng - a.lng);
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(rad(a.lat)) * Math.cos(rad(b.lat)) * Math.sin(dLng / 2) ** 2;
  return 2 * EARTH_RADIUS_M * Math.asin(Math.sqrt(h));
}

export function isInMdp(p: LatLng): boolean {
  return p.lat >= MDP_BOUNDS.south && p.lat <= MDP_BOUNDS.north && p.lng >= MDP_BOUNDS.west && p.lng <= MDP_BOUNDS.east;
}

const CITY = 'Mar del Plata';
// Partes de una dirección que no dicen nada de la zona: ciudad, partido, provincia, país y código postal.
const NOT_A_ZONE = /mar del plata|general pueyrred[oó]n|buenos aires|argentina|^partido\b|^[a-z]?\d{4}[a-z]{0,3}$/i;
// Altura de una calle: "Colón 2345", "Colón al 2300", "Colón N° 2345". No toca nombres de calle con número
// ("Calle 21", "Diagonal 3"), porque ahí el número es el nombre.
const HOUSE_NUMBER = /(?<!\b(?:calle|diagonal|diag\.|ruta|av\.|avenida))\s+(?:(?:al|n[°º]|nro\.?|n\.)\s*)?\d+[a-z]?\b/giu;

/**
 * Zona apta para contestar a cualquiera (consulta de patente): nunca una dirección exacta. El barrio si la
 * dirección lo trae (la última parte que no es ciudad, provincia ni país); si no, la calle sin la altura; si
 * no queda nada, "Mar del Plata".
 */
export function publicZone(address: string | null | undefined): string {
  const parts = (address ?? '')
    .split(',')
    .map((p) => p.trim())
    .filter((p) => p && !/^\d+[a-z]?$/i.test(p) && !NOT_A_ZONE.test(p));
  if (parts.length === 0) return CITY;
  const zone = parts.length >= 2 ? parts[parts.length - 1]! : parts[0]!.replace(HOUSE_NUMBER, '');
  const clean = zone.replace(/\s{2,}/g, ' ').trim();
  return clean && !/\d{3,}/.test(clean) ? clean : CITY;
}
