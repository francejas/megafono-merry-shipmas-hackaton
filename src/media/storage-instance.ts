import { LocalDiskStorage, type MediaStorage } from '@/src/media/storage';

let current: MediaStorage | null = null;

/** Almacenamiento compartido por la ruta pública y los handlers. Los tests lo reemplazan. */
export function getMediaStorage(): MediaStorage {
  return (current ??= new LocalDiskStorage());
}

export function setMediaStorage(storage: MediaStorage | null): void {
  current = storage;
}
