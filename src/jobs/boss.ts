import { PgBoss } from 'pg-boss';
import { directDatabaseUrl, env } from '@/src/config/env';
import { describeError } from '@/src/errors';

export const QUEUES = {
  processConversation: 'process-conversation',
  plateMatch: 'plate-match',
  deriveMedia: 'derive-media',
  publishInstagram: 'publish-instagram',
  publishChannel: 'publish-channel',
  sendPush: 'send-push',
} as const;

export type QueueName = (typeof QUEUES)[keyof typeof QUEUES];

/**
 * Reintentos de process-conversation (se fijan a nivel de COLA, en createQueue/updateQueue; no hace falta
 * repetirlos en cada send/upsert). Cubren caídas transitorias de Gemini (LlmUnavailableError):
 * hasta 3 reintentos, con espera de 30 s que se duplica, y 5 min máximo por ejecución.
 */
export const CONVERSATION_QUEUE_OPTIONS = {
  retryLimit: 3,
  retryDelay: 30,
  retryBackoff: true,
  expireInSeconds: 300,
} as const;

/**
 * Reintentos de publish-instagram: una caída corta de Meta o de la red no debe agotarlos. `expireInSeconds`
 * explícito (15 min): holgado sobre el peor caso de un trabajo (~10 min, ver CALL_TIMEOUT_MS en
 * src/publish/instagram.ts) y por debajo de los 20 min en que el panel da por trabada una publicación.
 */
export const INSTAGRAM_QUEUE_OPTIONS = {
  retryLimit: 3,
  retryDelay: 30,
  retryBackoff: true,
  expireInSeconds: 900,
} as const;

let bossPromise: Promise<PgBoss> | undefined;

/**
 * Singleton perezoso: arranca pg-boss contra la conexión directa (schema `pgboss`, ver directDatabaseUrl) y crea las colas
 * una sola vez. En pg-boss 12 las colas deben crearse explícitamente antes de enviar o trabajar.
 */
export function getBoss(): Promise<PgBoss> {
  bossPromise ??= (async () => {
    const boss = new PgBoss({ connectionString: directDatabaseUrl() });
    boss.on('error', (err) => console.error('[pg-boss]', describeError(err)));
    await boss.start();
    for (const name of Object.values(QUEUES)) {
      const isConversation = name === QUEUES.processConversation;
      const isInstagram = name === QUEUES.publishInstagram;
      await boss.createQueue(name, {
        // process-conversation: un trabajo en cola y uno activo como máximo por conversación
        // (singletonKey). Garantiza que nunca corran dos a la vez para la misma conversación.
        policy: isConversation ? 'stately' : 'standard',
        ...(isConversation ? CONVERSATION_QUEUE_OPTIONS : {}),
        ...(isInstagram ? INSTAGRAM_QUEUE_OPTIONS : {}),
      });
      // createQueue no toca una cola que ya existe: se actualizan los reintentos para bases previas.
      if (isConversation) await boss.updateQueue(name, CONVERSATION_QUEUE_OPTIONS);
      if (isInstagram) await boss.updateQueue(name, INSTAGRAM_QUEUE_OPTIONS);
    }
    return boss;
  })().catch((err) => {
    bossPromise = undefined;
    throw err;
  });
  return bossPromise;
}

/** Detiene pg-boss (tests y apagado). Un próximo getBoss() arranca una instancia nueva. */
export async function stopBoss(): Promise<void> {
  const pending = bossPromise;
  bossPromise = undefined;
  if (!pending) return;
  const boss = await pending;
  // Holgado para un aviso del Canal en curso (espera conexión y turno); Vercel corta a los 60 s (vercel.json).
  await boss.stop({ timeout: 50_000 });
}

/**
 * Encola el procesamiento de una conversación con debounce "trailing": corre una sola vez,
 * `delaySeconds` después del ÚLTIMO mensaje.
 *
 * Mecanismo: `boss.upsert` con `singletonKey = conversationId` sobre una cola `stately`.
 *  - Si hay un trabajo pendiente (created/retry) de esa conversación, lo ACTUALIZA moviendo su
 *    `startAfter` a now + delay (reprograma). Un `send` con singletonKey no sirve: rechaza el
 *    segundo envío en vez de reprogramar, y el silencio se mediría desde el primer mensaje.
 *  - Si no hay pendiente, inserta uno nuevo. Si hay uno ACTIVO (procesándose), el insert es
 *    válido (la política stately permite 1 por estado), así que el mensaje nuevo no se pierde:
 *    queda esperando y corre cuando termine el activo y venza la ventana. La política también
 *    impide que dos corran a la vez para la misma conversación.
 *  - Con `delaySeconds` 0 (un toque de botón) el trabajo pendiente se adelanta a ya: lo que estaba
 *    esperando la ventana se procesa junto con el botón, en orden.
 */
export async function enqueueConversation(
  conversationId: string,
  delaySeconds: number = env.DEBOUNCE_SECONDS,
): Promise<void> {
  const boss = await getBoss();
  await boss.upsert(
    QUEUES.processConversation,
    { conversationId },
    { singletonKey: conversationId, startAfter: delaySeconds },
  );
}

/** Encola un trabajo simple (sin debounce) en la cola indicada. */
export async function enqueueJob(queue: QueueName, data: object): Promise<void> {
  const boss = await getBoss();
  await boss.send(queue, data);
}
