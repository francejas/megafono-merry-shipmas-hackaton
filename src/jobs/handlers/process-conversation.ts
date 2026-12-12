import type { WorkHandler } from 'pg-boss';
import { CONVERSATION_QUEUE_OPTIONS } from '@/src/jobs/boss';
import { runConversation } from '@/src/reports/runner';

/**
 * `job.retryCount` (siempre presente en el Job de pg-boss 12) cuenta los reintentos ya hechos; con
 * `retryLimit` de la cola, el último intento es el que tiene retryCount >= retryLimit.
 */
export const processConversation: WorkHandler<{ conversationId: string }, void> = async (jobs) => {
  for (const job of jobs) {
    await runConversation(job.data.conversationId, {
      lastAttempt: job.retryCount >= CONVERSATION_QUEUE_OPTIONS.retryLimit,
    });
  }
};
