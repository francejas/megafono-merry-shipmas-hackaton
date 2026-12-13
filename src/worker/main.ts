import { env } from '@/src/config/env';
import { QUEUES, getBoss, stopBoss } from '@/src/jobs/boss';
import { handlers } from '@/src/jobs/handlers';
import { pool } from '@/src/db/client';
import { getChannelSocket, startChannelSocket } from '@/src/publish/channel/socket';

// El listener de 'error' del pool vive en src/db/client.ts (vale para la web y el worker).

const isLocal = (url: string) => ['localhost', '127.0.0.1', '[::1]'].includes(URL.parse(url)?.hostname ?? '');

async function main() {
  // Los links que reciben los vecinos se arman con PUBLIC_BASE_URL.
  if (isLocal(env.PUBLIC_BASE_URL) && !isLocal(env.DATABASE_URL)) {
    throw new Error('PUBLIC_BASE_URL es local pero la base de datos no: poné la dirección pública de la web');
  }

  const boss = await getBoss();
  // El socket del Canal arranca siempre (aunque falte CHANNEL_JID) para poder vincular el celular por QR. Va antes
  // de registrar las colas: un trabajo del Canal pendiente del reinicio lo encuentra conectando (y espera, A-3).
  startChannelSocket();

  const listening: string[] = [];
  for (const [queue, handler] of Object.entries(handlers)) {
    if (!handler) continue;
    // Canal: concurrencia 1 para que los turnos entre envíos (15-30 s) se serialicen.
    if (queue === QUEUES.publishChannel) await boss.work(queue, { localConcurrency: 1 }, handler);
    else await boss.work(queue, handler);
    listening.push(queue);
  }
  console.log(
    listening.length
      ? `[worker] escuchando colas: ${listening.join(', ')}`
      : '[worker] sin handlers registrados todavía',
  );

  let stopping = false;
  const shutdown = async (signal: string) => {
    if (stopping) return;
    stopping = true;
    console.log(`[worker] ${signal}: cerrando`);
    try {
      await getChannelSocket()?.stop();
      await stopBoss();
      await pool.end();
    } finally {
      process.exit(0);
    }
  };
  process.on('SIGINT', () => void shutdown('SIGINT'));
  process.on('SIGTERM', () => void shutdown('SIGTERM'));
}

main().catch((err) => {
  console.error('[worker] error fatal', err);
  process.exit(1);
});
