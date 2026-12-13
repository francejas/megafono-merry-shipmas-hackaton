import { checkPublicBaseUrl } from '@/src/config/env';
import { QUEUES, getBoss, stopBoss } from '@/src/jobs/boss';
import { handlers } from '@/src/jobs/handlers';
import { pool } from '@/src/db/client';
import { getChannelSocket, startChannelSocket } from '@/src/publish/channel/socket';
import { acquireWorkerLock } from '@/src/worker/lock';

// El listener de 'error' del pool vive en src/db/client.ts (vale para la web y el worker).

let stopping = false;
async function shutdown(signal: string): Promise<void> {
  if (stopping) return;
  stopping = true;
  console.log(`[worker] ${signal}: cerrando`);
  try {
    // Primero terminan los trabajos en curso: uno del Canal todavía necesita el socket para enviar.
    await stopBoss();
    await getChannelSocket()?.stop();
    await pool.end();
  } finally {
    process.exit(0);
  }
}

async function main() {
  checkPublicBaseUrl();
  // Antes de esperar el turno: en un contenedor (PID 1) una señal sin handler se ignora.
  process.on('SIGINT', () => void shutdown('SIGINT'));
  process.on('SIGTERM', () => void shutdown('SIGTERM'));
  await acquireWorkerLock();
  const boss = await getBoss();
  // El socket del Canal arranca siempre (aunque falte CHANNEL_JID) para poder vincular el celular por QR. Va antes
  // de registrar las colas: un trabajo del Canal pendiente del reinicio lo encuentra conectando (y espera, A-3).
  startChannelSocket();

  for (const [queue, handler] of Object.entries(handlers)) {
    // Canal: concurrencia 1 para que los turnos entre envíos (15-30 s) se serialicen.
    if (queue === QUEUES.publishChannel) await boss.work(queue, { localConcurrency: 1 }, handler);
    else await boss.work(queue, handler);
  }
  console.log(`[worker] escuchando colas: ${Object.keys(handlers).join(', ')}`);
}

main().catch((err) => {
  console.error('[worker] error fatal', err);
  process.exit(1);
});
