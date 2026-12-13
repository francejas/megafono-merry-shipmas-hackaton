import { eq } from 'drizzle-orm';
import { expect, it, vi } from 'vitest';
import { db } from '@/src/db/client';
import { reports } from '@/src/db/schema';
import { geocodeMissingReports } from '@/src/reports/regeocode';
import { insertReport } from './helpers';

const reportOf = async (id: string) => (await db.select().from(reports).where(eq(reports.id, id)))[0]!;

it('ubica los reportes sin coordenadas que tienen dirección y deja los demás como están', async () => {
  const sinUbicar = await insertReport({ addressText: 'Hernandarias y González Chávez' });
  const noEncontrado = await insertReport({ addressText: 'Calle Inventada 123' });
  const sinDireccion = await insertReport();
  const yaUbicado = await insertReport({ addressText: 'Luro 100', lat: -38, lng: -57.55, locationConfidence: 0.9 });

  const geocode = vi.fn(async (text: string) =>
    text.startsWith('Hernandarias')
      ? { lat: -38.05, lng: -57.6, label: 'Hernandarias y González Chávez, Mar del Plata', confidence: 0.85, source: 'google' as const }
      : null,
  );
  const result = await geocodeMissingReports(geocode);

  expect(geocode).not.toHaveBeenCalledWith('Luro 100');
  expect(result.located).toBe(1);
  expect(result.notFound).toEqual([noEncontrado.id]);

  const r = await reportOf(sinUbicar.id);
  expect([r.lat, r.lng, r.locationConfidence]).toEqual([-38.05, -57.6, 0.85]);
  expect(r.addressText).toBe('Hernandarias y González Chávez, Mar del Plata');
  expect((await reportOf(noEncontrado.id)).lat).toBeNull();
  expect((await reportOf(sinDireccion.id)).lat).toBeNull();
  expect((await reportOf(yaUbicado.id)).lat).toBe(-38);
});
