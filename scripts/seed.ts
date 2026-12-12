// Siembra los 30 reportes inventados de la demo. Uso: npm run demo:seed [-- --sin-ab123cd]
// Es idempotente: reemplaza lo sembrado antes, no duplica.
import { pool } from '@/src/db/client';
import { seedDemo } from '@/src/demo/seed';

// --sin-ab123cd: no siembra el robo de la moto AB123CD (toma completa 1, 2 y 4 del guion).
const withoutAb123cd = process.argv.includes('--sin-ab123cd');

try {
  const res = await seedDemo({ withoutAb123cd });
  console.log(`Demo sembrada: ${res.reports} reportes, ${res.images} con imagen de ejemplo.`);
} catch (e) {
  console.error(e instanceof Error ? e.message : e);
  process.exitCode = 1;
} finally {
  await pool.end();
}
