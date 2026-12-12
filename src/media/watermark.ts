import sharp from 'sharp';
import type { WatermarkSettings } from '@/src/media/watermark-settings';

/**
 * Aplica el logo sobre la imagen y devuelve un JPEG con las mismas dimensiones
 * que la entrada ya orientada según EXIF.
 */
export async function watermarkImage(
  input: Uint8Array,
  logo: Uint8Array,
  opts: WatermarkSettings,
): Promise<Uint8Array> {
  // Se materializa la rotación EXIF primero para conocer el tamaño real.
  const oriented = await sharp(input).rotate().toBuffer({ resolveWithObject: true });
  const { width, height } = oriented.info;

  const logoWidth = Math.max(1, Math.round((width * opts.widthPct) / 100));
  const scaled = await sharp(logo)
    .resize({ width: Math.min(logoWidth, width), height: Math.max(1, height - 2 * Math.round(width * 0.03)), fit: 'inside' })
    .ensureAlpha()
    .toBuffer({ resolveWithObject: true });
  const faded = await sharp(scaled.data)
    .composite([{ input: Buffer.from([0, 0, 0, Math.round(opts.opacity * 255)]), raw: { width: 1, height: 1, channels: 4 }, tile: true, blend: 'dest-in' }])
    .png()
    .toBuffer();

  const lw = scaled.info.width;
  const lh = scaled.info.height;
  const margin = Math.round(width * 0.03);
  const left = opts.position.endsWith('right')
    ? width - lw - margin
    : opts.position.endsWith('left')
      ? margin
      : Math.round((width - lw) / 2);
  const top = opts.position.startsWith('bottom')
    ? height - lh - margin
    : opts.position.startsWith('top')
      ? margin
      : Math.round((height - lh) / 2);

  const out = await sharp(oriented.data)
    .composite([{ input: faded, left: Math.min(Math.max(0, left), width - lw), top: Math.min(Math.max(0, top), height - lh) }])
    .jpeg({ quality: 85 })
    .toBuffer();
  return new Uint8Array(out);
}
