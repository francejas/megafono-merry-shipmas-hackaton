// Reinicia la demo: borra reportes, publicaciones, coincidencias, conversaciones, mensajes, contactos
// y trabajos de la cola, y vuelve a sembrar. Conserva admins, ajustes y la sesión de WhatsApp (Baileys).
// Uso: npm run demo:reset [-- --sin-ab123cd]
import { pool } from '@/src/db/client';
import { resetDemo } from '@/src/demo/reset';

// --sin-ab123cd: no siembra el robo de la moto AB123CD (toma completa 1, 2 y 4 del guion).
const withoutAb123cd = process.argv.includes('--sin-ab123cd');

try {
  const { deleted: d, seeded: s } = await resetDemo({ withoutAb123cd });
  console.log(
    `Demo reiniciada. Borrado: ${d.reports} reportes, ${d.media} imágenes, ${d.publications} publicaciones, ` +
      `${d.matches} coincidencias, ${d.conversations} conversaciones, ${d.messages} mensajes, ` +
      `${d.contacts} contactos, ${d.jobs} trabajos en cola.`,
  );
  console.log(`Sembrado: ${s.reports} reportes, ${s.images} con imagen de ejemplo.`);
} catch (e) {
  console.error(e instanceof Error ? e.message : e);
  process.exitCode = 1;
} finally {
  await pool.end();
}
