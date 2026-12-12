// Ubica en el mapa los reportes que quedaron sin coordenadas (por ejemplo, creados antes de configurar
// GOOGLE_MAPS_KEY). Uso: npm run reports:geocode
import { env } from '@/src/config/env';
import { pool } from '@/src/db/client';
import { geocodeMissingReports } from '@/src/reports/regeocode';

try {
  if (!env.GOOGLE_MAPS_KEY) console.warn('Falta GOOGLE_MAPS_KEY: se usa solo Nominatim, que no resuelve esquinas.');
  const { located, notFound } = await geocodeMissingReports();
  console.log(`Ubicados: ${located}. Sin encontrar: ${notFound.length}.`);
  for (const id of notFound) console.log(`  sin encontrar: ${id}`);
} catch (e) {
  console.error(e instanceof Error ? e.name : e);
  process.exitCode = 1;
} finally {
  await pool.end();
}
