import { describe, expect, it, vi } from 'vitest';
import { VercelBlobStorage, type BlobOps } from '@/src/media/blob-storage';
import { LocalDiskStorage } from '@/src/media/storage';
import { createMediaStorage } from '@/src/media/storage-instance';

/** Store privado en memoria con la misma forma de respuesta que `get` de @vercel/blob. */
function fakeOps() {
  const files = new Map<string, { bytes: Uint8Array<ArrayBuffer>; contentType: string }>();
  const ops = {
    put: vi.fn(async (pathname: string, body: Buffer, opts: { contentType: string }) => {
      files.set(pathname, { bytes: new Uint8Array(body), contentType: opts.contentType });
      return { pathname };
    }),
    get: vi.fn(async (pathname: string) => {
      const f = files.get(pathname);
      if (!f) return null;
      return {
        statusCode: 200,
        stream: new Response(f.bytes).body,
        headers: new Headers(),
        blob: { contentType: f.contentType, size: f.bytes.length },
      };
    }),
    del: vi.fn(async (pathname: string) => {
      files.delete(pathname);
    }),
  };
  return { files, ops, storage: new VercelBlobStorage(ops as unknown as BlobOps) };
}

describe('VercelBlobStorage', () => {
  it('guarda privado bajo media/, sin sufijo, y lee bytes y mime', async () => {
    const { ops, storage } = fakeOps();
    await storage.put('a.jpg', new Uint8Array([1, 2, 3]), 'image/jpeg');
    expect(ops.put).toHaveBeenCalledWith('media/a.jpg', expect.any(Buffer), {
      access: 'private',
      contentType: 'image/jpeg',
      addRandomSuffix: false,
      allowOverwrite: true,
    });
    const got = await storage.get('a.jpg');
    expect(ops.get).toHaveBeenCalledWith('media/a.jpg', { access: 'private' });
    expect(got?.mime).toBe('image/jpeg');
    expect([...(got?.bytes ?? [])]).toEqual([1, 2, 3]);
  });

  it('get de una clave inexistente da null; delete borra', async () => {
    const { storage, files } = fakeOps();
    expect(await storage.get('nada.jpg')).toBeNull();
    await storage.put('b.ogg', new Uint8Array([9]), 'audio/ogg');
    await storage.delete('b.ogg');
    expect(files.size).toBe(0);
    expect(await storage.get('b.ogg')).toBeNull();
  });

  it('rechaza claves con separadores o ..', async () => {
    const { storage, ops } = fakeOps();
    for (const k of ['../x', 'a/b', 'a\\b', '..', '']) {
      await expect(storage.put(k, new Uint8Array(), 'x/y')).rejects.toThrow('inválida');
      await expect(storage.get(k)).rejects.toThrow('inválida');
    }
    expect(ops.put).not.toHaveBeenCalled();
  });
});

describe('createMediaStorage', () => {
  it('con credenciales de Blob usa Blob; sin ellas, el disco local', () => {
    expect(createMediaStorage({ BLOB_READ_WRITE_TOKEN: 't' })).toBeInstanceOf(VercelBlobStorage);
    expect(createMediaStorage({ BLOB_STORE_ID: 'store_x' })).toBeInstanceOf(VercelBlobStorage);
    expect(createMediaStorage({})).toBeInstanceOf(LocalDiskStorage);
  });
});
