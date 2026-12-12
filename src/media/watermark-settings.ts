import { eq } from 'drizzle-orm';
import { z } from 'zod';
import { db } from '@/src/db/client';
import { settings } from '@/src/db/schema';

export const watermarkSettingsSchema = z.object({
  position: z.enum(['bottom-right', 'bottom-left', 'top-right', 'top-left', 'center']),
  widthPct: z.number().min(5).max(60),
  opacity: z.number().min(0.1).max(1),
});

export type WatermarkSettings = z.infer<typeof watermarkSettingsSchema>;

export const DEFAULT_WATERMARK: WatermarkSettings = { position: 'bottom-right', widthPct: 22, opacity: 0.85 };

/** Configuración de la marca de agua (clave `watermark`); si falta o es inválida, el default. */
export async function getWatermarkSettings(): Promise<WatermarkSettings> {
  const [row] = await db.select().from(settings).where(eq(settings.key, 'watermark'));
  const parsed = watermarkSettingsSchema.safeParse(row?.value);
  return parsed.success ? parsed.data : DEFAULT_WATERMARK;
}
