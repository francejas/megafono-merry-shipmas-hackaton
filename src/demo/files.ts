import { getMediaStorage } from '@/src/media/storage-instance';

/**
 * Borra archivos de media sin cortar ante un fallo: loguea cuántos no se pudieron borrar (sin claves ni datos)
 * y sigue. Devuelve esa cantidad.
 */
export async function deleteMediaFiles(keys: Iterable<string>): Promise<number> {
  const storage = getMediaStorage();
  const results = await Promise.allSettled([...new Set(keys)].map((k) => storage.delete(k)));
  const failed = results.filter((r) => r.status === 'rejected').length;
  if (failed > 0) console.error(`demo: no se pudieron borrar ${failed} archivo(s) de media`);
  return failed;
}
