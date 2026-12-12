import { eq } from 'drizzle-orm';
import { db } from '@/src/db/client';
import { settings } from '@/src/db/schema';

/** Claves de `settings` que usa el Canal. */
export type ChannelSettingKey =
  | 'autoPublishVehicleTheft'
  | 'channelSendImages'
  | 'channelStatus'
  | 'channelQr'
  | 'channelLastSentAt';

export async function getSetting(
  key: ChannelSettingKey,
  executor: Pick<typeof db, 'select'> = db,
): Promise<unknown> {
  const [row] = await executor.select().from(settings).where(eq(settings.key, key));
  return row?.value;
}

/** Los interruptores booleanos (default `false` si falta o no es booleano). */
export async function getFlag(
  key: 'autoPublishVehicleTheft' | 'channelSendImages',
  executor: Pick<typeof db, 'select'> = db,
): Promise<boolean> {
  return (await getSetting(key, executor)) === true;
}

/**
 * Guarda una clave. `null` (o `undefined`) la borra: Drizzle manda el `null` de JS como SQL NULL, no como el
 * JSON `null`, y `settings.value` es NOT NULL (23502). Para `getSetting` una clave ausente vale `undefined`.
 */
export async function setSetting(key: ChannelSettingKey, value: unknown): Promise<void> {
  if (value === null || value === undefined) {
    await db.delete(settings).where(eq(settings.key, key));
    return;
  }
  await db
    .insert(settings)
    .values({ key, value })
    .onConflictDoUpdate({ target: settings.key, set: { value, updatedAt: new Date() } });
}
