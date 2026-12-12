import { env, type Env } from '@/src/config/env';
import { VercelBlobStorage } from '@/src/media/blob-storage';
import { LocalDiskStorage, type MediaStorage } from '@/src/media/storage';

let current: MediaStorage | null = null;

/**
 * Con credenciales de Vercel Blob (token de lectura y escritura, o el id del store para OIDC en Vercel) la media
 * va a Blob: la web en Vercel y el worker en la PC tienen que ver los mismos archivos. Sin ellas, al disco local
 * (MEDIA_DIR), como en desarrollo y en los tests.
 */
export function createMediaStorage(source: Pick<Env, 'BLOB_READ_WRITE_TOKEN' | 'BLOB_STORE_ID'> = env): MediaStorage {
  return source.BLOB_READ_WRITE_TOKEN || source.BLOB_STORE_ID ? new VercelBlobStorage() : new LocalDiskStorage();
}

/** Almacenamiento compartido por las rutas de media, el runner y los handlers. Los tests lo reemplazan. */
export function getMediaStorage(): MediaStorage {
  return (current ??= createMediaStorage());
}

export function setMediaStorage(storage: MediaStorage | null): void {
  current = storage;
}
