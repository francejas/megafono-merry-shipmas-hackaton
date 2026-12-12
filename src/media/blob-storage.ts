import { del, get, put } from '@vercel/blob';
import { assertSafeKey, type MediaStorage } from '@/src/media/storage';

/** Operaciones de `@vercel/blob` que usa el almacenamiento. Los tests las reemplazan. */
export type BlobOps = { put: typeof put; get: typeof get; del: typeof del };

const defaultOps: BlobOps = { put, get, del };

/**
 * Media en un store privado de Vercel Blob, bajo `media/<clave>`. Nada es público: las imágenes salen solo por las
 * rutas `/media/[key]` (derivados aprobados) y `/api/admin/media/[key]` (admins), que leen desde acá. Las claves son
 * UUID y nunca se pisan, así que la caché del CDN de Blob no puede servir una versión vieja.
 *
 * Credenciales: las toma el SDK del entorno (`BLOB_READ_WRITE_TOKEN`, o el token OIDC de Vercel con `BLOB_STORE_ID`).
 */
export class VercelBlobStorage implements MediaStorage {
  constructor(private readonly ops: BlobOps = defaultOps) {}

  private pathname(key: string): string {
    assertSafeKey(key);
    return `media/${key}`;
  }

  async put(key: string, bytes: Uint8Array, mime: string): Promise<void> {
    await this.ops.put(this.pathname(key), Buffer.from(bytes), {
      access: 'private',
      contentType: mime,
      addRandomSuffix: false,
      allowOverwrite: true,
    });
  }

  async get(key: string): Promise<{ bytes: Uint8Array; mime: string } | null> {
    const res = await this.ops.get(this.pathname(key), { access: 'private' });
    if (!res || res.statusCode !== 200) return null;
    const bytes = new Uint8Array(await new Response(res.stream).arrayBuffer());
    return { bytes, mime: res.blob.contentType };
  }

  async delete(key: string): Promise<void> {
    await this.ops.del(this.pathname(key));
  }
}
