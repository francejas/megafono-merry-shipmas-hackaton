import { setTimeout as sleep } from 'node:timers/promises';
import pg from 'pg';
import { directDatabaseUrl } from '@/src/config/env';
import { describeError } from '@/src/errors';

/** Identifica el turno del worker entre los advisory locks de la base (número arbitrario, pero fijo). */
const WORKER_LOCK = 7_340_921;
const RETRY_MS = 5_000;

/**
 * Un solo worker a la vez: dos comparten la sesión de WhatsApp y se desconectan entre sí. En cada deploy Vercel
 * arranca el nuevo antes de frenar el viejo, así que el nuevo espera acá hasta que el viejo termine. El turno dura
 * lo que dura la conexión: al salir el proceso, Postgres lo libera. Si solo se corta la red, el worker sigue
 * trabajando y lo vuelve a pedir.
 */
export async function acquireWorkerLock(): Promise<void> {
  const client = new pg.Client({ connectionString: directDatabaseUrl(), keepAlive: true });
  let held = false;
  client.on('error', (err) => {
    if (!held) return; // todavía esperando: falla la consulta de abajo
    held = false;
    console.error('[worker] se perdió el turno, se vuelve a pedir', describeError(err));
    void reacquire();
  });
  await client.connect();
  const { rows } = await client.query('select pg_try_advisory_lock($1) as ok', [WORKER_LOCK]);
  if (!rows[0].ok) {
    console.log('[worker] hay otro worker corriendo: espero a que termine');
    await client.query('select pg_advisory_lock($1)', [WORKER_LOCK]);
  }
  held = true;
}

async function reacquire(): Promise<void> {
  for (;;) {
    await sleep(RETRY_MS);
    try {
      return await acquireWorkerLock();
    } catch (err) {
      console.error('[worker] no se pudo recuperar el turno', describeError(err));
    }
  }
}
