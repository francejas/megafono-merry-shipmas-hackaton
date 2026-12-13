import { z } from 'zod';
import { withAdmin } from '@/src/auth/guards';
import { db } from '@/src/db/client';
import { notifyEvent } from '@/src/events/notify';
import { parseBody } from '@/src/http';
import { setSetting } from '@/src/publish/channel/settings';

const bodySchema = z
  .object({ autoPublishVehicleTheft: z.boolean(), channelSendImages: z.boolean() })
  .partial()
  .strict()
  .refine((v) => Object.keys(v).length > 0);

export const PATCH = withAdmin(async (req) => {
  const changes = await parseBody(req, bodySchema);
  for (const [key, value] of Object.entries(changes)) {
    await setSetting(key as 'autoPublishVehicleTheft' | 'channelSendImages', value);
  }
  await notifyEvent(db, { type: 'channel.updated' });
  return Response.json(changes);
});
