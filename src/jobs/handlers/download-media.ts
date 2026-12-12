import { eq } from 'drizzle-orm';
import type { WorkHandler } from 'pg-boss';
import { createWhatsAppClient } from '@/src/channels/whatsapp/client';
import { db } from '@/src/db/client';
import { messages } from '@/src/db/schema';
import { newMediaKey } from '@/src/media/storage';
import { getMediaStorage } from '@/src/media/storage-instance';

/** Reintento de descarga de un archivo: baja y guarda la media de un mensaje por su id. */
export async function downloadMessageMedia(messageId: string): Promise<void> {
  const [m] = await db.select().from(messages).where(eq(messages.id, messageId));
  if (!m || m.mediaKey) return;
  const raw = m.raw as Record<string, { id?: unknown } | undefined> | null;
  const mediaId = raw?.[m.kind]?.id;
  if (typeof mediaId !== 'string') return;
  const { bytes, mimeType } = await createWhatsAppClient().downloadMedia(mediaId);
  const key = newMediaKey(mimeType);
  await getMediaStorage().put(key, bytes, mimeType);
  await db.update(messages).set({ mediaKey: key }).where(eq(messages.id, messageId));
}

export const downloadMedia: WorkHandler<{ messageId: string }, void> = async (jobs) => {
  for (const job of jobs) await downloadMessageMedia(job.data.messageId);
};
