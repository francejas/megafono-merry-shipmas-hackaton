import { randomUUID } from 'node:crypto';
import { mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { env } from '@/src/config/env';

export interface MediaStorage {
  put(key: string, bytes: Uint8Array, mime: string): Promise<void>;
  get(key: string): Promise<{ bytes: Uint8Array; mime: string } | null>;
  /** Borra el archivo y su metadato. Si no existe, no falla. */
  delete(key: string): Promise<void>;
}

const EXTENSIONS: Record<string, string> = {
  'audio/ogg': 'ogg',
  'audio/mpeg': 'mp3',
  'audio/mp4': 'm4a',
  'audio/aac': 'aac',
  'audio/amr': 'amr',
  'image/jpeg': 'jpg',
  'image/png': 'png',
  'image/webp': 'webp',
  'video/mp4': 'mp4',
  'video/3gpp': '3gp',
};

/** Clave nueva: UUID + extensión según el mime (sin parámetros como `; codecs=opus`). */
export function newMediaKey(mime: string): string {
  const ext = EXTENSIONS[mime.split(';')[0].trim().toLowerCase()];
  return ext ? `${randomUUID()}.${ext}` : randomUUID();
}

/** Las claves se sirven desde una URL (Task 12): nada de separadores ni `..`. */
export function assertSafeKey(key: string): void {
  if (!key || key.includes('/') || key.includes('\\') || key.includes('..') || key.includes('\0')) {
    throw new Error('Clave de media inválida');
  }
}

export class LocalDiskStorage implements MediaStorage {
  constructor(private readonly dir: string = env.MEDIA_DIR) {}

  private file(key: string): string {
    assertSafeKey(key);
    return path.join(this.dir, key);
  }

  async put(key: string, bytes: Uint8Array, mime: string): Promise<void> {
    const file = this.file(key);
    await mkdir(this.dir, { recursive: true });
    await writeFile(file, bytes);
    // El mime queda en un archivo aparte, al lado del contenido.
    await writeFile(`${file}.json`, JSON.stringify({ mime }));
  }

  async get(key: string): Promise<{ bytes: Uint8Array; mime: string } | null> {
    const file = this.file(key);
    try {
      const [bytes, meta] = await Promise.all([readFile(file), readFile(`${file}.json`, 'utf8')]);
      return { bytes: new Uint8Array(bytes), mime: (JSON.parse(meta) as { mime: string }).mime };
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code === 'ENOENT') return null;
      throw err;
    }
  }

  async delete(key: string): Promise<void> {
    const file = this.file(key);
    await rm(file, { force: true });
    await rm(`${file}.json`, { force: true });
  }
}
