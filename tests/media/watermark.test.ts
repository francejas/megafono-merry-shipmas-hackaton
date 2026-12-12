import { readFileSync } from 'node:fs';
import sharp from 'sharp';
import { describe, expect, it } from 'vitest';
import { watermarkImage } from '@/src/media/watermark';

const logo = new Uint8Array(readFileSync('public/watermark-demo.png'));
const opts = { position: 'bottom-right', widthPct: 22, opacity: 0.85 } as const;

const gray = (w: number, h: number, orientation?: number) => {
  const img = sharp({ create: { width: w, height: h, channels: 3, background: '#808080' } }).jpeg();
  return (orientation ? img.withMetadata({ orientation }) : img).toBuffer().then((b) => new Uint8Array(b));
};

const region = async (bytes: Uint8Array, left: number, top: number, width: number, height: number) =>
  sharp(bytes).extract({ left, top, width, height }).raw().toBuffer();

describe('watermarkImage', () => {
  it('1200x900 devuelve un JPEG del mismo tamaño y distinto del original', async () => {
    const input = await gray(1200, 900);
    const out = await watermarkImage(input, logo, opts);
    const meta = await sharp(out).metadata();
    expect([meta.width, meta.height, meta.format]).toEqual([1200, 900, 'jpeg']);
    expect(Buffer.from(out).equals(Buffer.from(input))).toBe(false);
  });

  it('una foto vertical mantiene sus dimensiones', async () => {
    const out = await watermarkImage(await gray(600, 1000), logo, opts);
    const meta = await sharp(out).metadata();
    expect([meta.width, meta.height]).toEqual([600, 1000]);
  });

  it('respeta la orientación EXIF', async () => {
    // 800x400 con orientation 6 (rotar 90°) se ve como 400x800.
    const out = await watermarkImage(await gray(800, 400, 6), logo, opts);
    const meta = await sharp(out).metadata();
    expect([meta.width, meta.height]).toEqual([400, 800]);
  });

  it('cambia la esquina del logo y deja intacta la opuesta', async () => {
    const input = await gray(1200, 900);
    const out = await watermarkImage(input, logo, opts);
    const [bin, bout] = await Promise.all([region(input, 700, 780, 480, 100), region(out, 700, 780, 480, 100)]);
    expect(bin.equals(bout)).toBe(false);
    const [tin, tout] = await Promise.all([region(input, 0, 0, 300, 100), region(out, 0, 0, 300, 100)]);
    expect(tin.equals(tout)).toBe(true);
  });

  it('respeta la posición top-left', async () => {
    const input = await gray(1200, 900);
    const out = await watermarkImage(input, logo, { ...opts, position: 'top-left' });
    const [a, b] = await Promise.all([region(input, 0, 0, 400, 100), region(out, 0, 0, 400, 100)]);
    expect(a.equals(b)).toBe(false);
  });

  it('un panorama 4000x120 no rompe y mantiene el tamaño', async () => {
    const out = await watermarkImage(await gray(4000, 120), logo, opts);
    const meta = await sharp(out).metadata();
    expect([meta.width, meta.height, meta.format]).toEqual([4000, 120, 'jpeg']);
  });

  it('un panorama 4000x120 con top-left no rompe', async () => {
    const out = await watermarkImage(await gray(4000, 120), logo, { ...opts, position: 'top-left' });
    const meta = await sharp(out).metadata();
    expect([meta.width, meta.height]).toEqual([4000, 120]);
  });

  it('no deja metadatos EXIF (GPS) en el resultado', async () => {
    const input = new Uint8Array(
      await sharp({ create: { width: 1200, height: 900, channels: 3, background: '#808080' } })
        .withExif({ IFD3: { GPSLatitudeRef: 'S', GPSLatitude: '38/1 0/1 0/1' } })
        .jpeg()
        .toBuffer(),
    );
    expect((await sharp(input).metadata()).exif).toBeDefined();
    const out = await watermarkImage(input, logo, opts);
    expect((await sharp(out).metadata()).exif).toBeUndefined();
    expect(Buffer.from(out).includes(Buffer.from('Exif'))).toBe(false);
    expect(Buffer.from(out).includes(Buffer.from('38/1'))).toBe(false);
  });
});
