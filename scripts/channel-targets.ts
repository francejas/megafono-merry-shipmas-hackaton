// Lista los grupos de la cuenta vinculada al Canal para elegir CHANNEL_JID (por ejemplo, el grupo de avisos
// de una comunidad). Uso, CON EL WORKER FRENADO (dos conexiones con la misma sesión se pisan):
//   npm run channel:targets
// Usa la sesión guardada en `baileys_auth`. Solo lee: no cierra la sesión del celular (end, nunca logout).
import { makeWASocket } from 'baileys';
import { pino } from 'pino';
import { pool } from '@/src/db/client';
// Alias: no es un hook de React, pero el prefijo `use` dispara react-hooks/rules-of-hooks.
import { usePostgresAuthState as loadAuthState } from '@/src/publish/channel/auth-state';
import { describeError } from '@/src/publish/channel/safe-error';
import { describeTargets } from '@/src/publish/channel/targets';

const TIMEOUT_MS = 30_000;

/** Aviso propio, sin datos internos: se muestra tal cual. Cualquier otro error pasa por describeError. */
class Notice extends Error {}

async function main(): Promise<void> {
  const { state, saveCreds } = await loadAuthState();
  // Con QR, `registered` queda en false (es del flujo por código); lo que indica el vínculo es `me`.
  if (!state.creds.me) {
    throw new Notice('No hay un celular vinculado: escaneá el QR en Ajustes del panel primero.');
  }
  const sock = makeWASocket({ auth: state, logger: pino({ level: 'silent' }), browser: ['Alertas MDP', 'Chrome', '1.0.0'] });
  const pendingSaves: Promise<void>[] = [];
  sock.ev.on('creds.update', () => {
    pendingSaves.push(saveCreds());
  });
  try {
    await new Promise<void>((resolve, reject) => {
      const timer = setTimeout(() => reject(new Notice('WhatsApp no respondió en 30 s')), TIMEOUT_MS);
      sock.ev.on('connection.update', (u) => {
        if (u.connection === 'open') {
          clearTimeout(timer);
          resolve();
        } else if (u.connection === 'close') {
          clearTimeout(timer);
          reject(new Notice('WhatsApp cerró la conexión. ¿Está corriendo el worker? Frenalo y probá de nuevo.'));
        }
      });
    });
    const groups = Object.values(await sock.groupFetchAllParticipating());
    const rows = describeTargets(groups);
    if (rows.length === 0) console.log('La cuenta no está en ningún grupo.');
    for (const r of rows) console.log(`${r.jid}  ${r.name}  (${r.kind})`);
    console.log('\nPoné el JID elegido en CHANNEL_JID del .env y volvé a levantar el worker.');
  } finally {
    sock.end(undefined);
    await Promise.allSettled(pendingSaves);
  }
}

try {
  await main();
} catch (e) {
  console.error(e instanceof Notice ? e.message : describeError(e));
  process.exitCode = 1;
} finally {
  await pool.end();
}
