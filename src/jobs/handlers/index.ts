import type { WorkHandler } from 'pg-boss';
import { QUEUES, type QueueName } from '@/src/jobs/boss';
import { deriveMedia } from '@/src/jobs/handlers/derive-media';
import { downloadMedia } from '@/src/jobs/handlers/download-media';
import { plateMatch } from '@/src/jobs/handlers/plate-match';
import { processConversation } from '@/src/jobs/handlers/process-conversation';
import { publishChannel } from '@/src/jobs/handlers/publish-channel';
import { publishInstagram } from '@/src/jobs/handlers/publish-instagram';
import { sendPush } from '@/src/jobs/handlers/send-push';

// Un handler por cola. Las tareas siguientes agregan los suyos.
export const handlers: Partial<Record<QueueName, WorkHandler<never, void>>> = {
  [QUEUES.processConversation]: processConversation,
  [QUEUES.downloadMedia]: downloadMedia,
  [QUEUES.plateMatch]: plateMatch,
  [QUEUES.sendPush]: sendPush,
  [QUEUES.deriveMedia]: deriveMedia,
  [QUEUES.publishInstagram]: publishInstagram,
  [QUEUES.publishChannel]: publishChannel,
};
