import { describe, expect, it } from 'vitest';
import { haversineMeters, isInMdp, publicZone } from '@/src/domain/geo';

describe('haversineMeters', () => {
  it('300 m al norte', () => {
    const a = { lat: -38.0042, lng: -57.5562 };
    const b = { lat: a.lat + 300 / 111_195, lng: a.lng };
    const d = haversineMeters(a, b);
    expect(d).toBeGreaterThan(295);
    expect(d).toBeLessThan(305);
  });
});

describe('isInMdp', () => {
  it('dentro y fuera', () => {
    expect(isInMdp({ lat: -38.0042, lng: -57.5562 })).toBe(true);
    expect(isInMdp({ lat: -34.6, lng: -58.4 })).toBe(false);
  });
});

describe('publicZone (zona sin dirección exacta)', () => {
  it.each([
    ['Av. Independencia y Rivadavia, Centro', 'Centro'],
    ['Calle 21 y Calle 482, Camet', 'Camet'],
    ['Av. Colón 2345, B7600 Mar del Plata, Provincia de Buenos Aires, Argentina', 'Av. Colón'],
    ['2345, Avenida Colón, La Perla, Mar del Plata, Partido de General Pueyrredón, Buenos Aires, B7600, Argentina', 'La Perla'],
    ['Güemes 1234, Mar del Plata', 'Güemes'],
    ['Colón al 1200', 'Colón'],
    ['Rivadavia N° 3456', 'Rivadavia'],
    ['Juan B. Justo y Jara', 'Juan B. Justo y Jara'],
    ['Mar del Plata, Buenos Aires, Argentina', 'Mar del Plata'],
    ['', 'Mar del Plata'],
  ])('%s -> %s', (address, zone) => {
    expect(publicZone(address)).toBe(zone);
  });

  it('null o sin datos: Mar del Plata', () => {
    expect(publicZone(null)).toBe('Mar del Plata');
  });
});
