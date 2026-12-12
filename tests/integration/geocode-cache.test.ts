import { expect, it } from 'vitest';
import { defaultGeocodeCache, type GeocodeResult } from '@/src/geocode/geocode';

it('la caché por defecto guarda y recupera un resultado en geocode_cache', async () => {
  const r: GeocodeResult = { lat: -38, lng: -57.55, label: 'Luro 100', confidence: 0.9, source: 'google' };
  expect(await defaultGeocodeCache.get('luro 100')).toBeNull();
  await defaultGeocodeCache.set('luro 100', r);
  expect(await defaultGeocodeCache.get('luro 100')).toEqual(r);
  const r2 = { ...r, label: 'otro' };
  await defaultGeocodeCache.set('luro 100', r2);
  expect(await defaultGeocodeCache.get('luro 100')).toEqual(r2);
});
