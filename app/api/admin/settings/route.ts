import { z } from 'zod';
import { withAdmin } from '@/src/auth/guards';
import { db } from '@/src/db/client';
import { notifyEvent } from '@/src/events/notify';
import { setSetting } from '@/src/publish/channel/settings';

const bodySchema = z
  .object({ autoPublishVehicleTheft: z.boolean(), channelSendImages: z.boolean() })
  .partial()
  .strict();

export const PATCH = withAdmin(async (req) => {
  let json: unknown;
  try {
    json = await req.json();
  } catch {
    json = undefined;
  }
  const parsed = bodySchema.safeParse(json);
  if (!parsed.success || Object.keys(parsed.data).length === 0) {
    return Response.json({ error: 'invalid_body' }, { status: 400 });
  }
  for (const [key, value] of Object.entries(parsed.data)) {
    await setSetting(key as 'autoPublishVehicleTheft' | 'channelSendImages', value);
  }
  await notifyEvent(db, { type: 'channel.updated' });
  return Response.json(parsed.data);
});
