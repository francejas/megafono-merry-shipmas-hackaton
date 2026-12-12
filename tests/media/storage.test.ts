import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { LocalDiskStorage, newMediaKey } from '@/src/media/storage';

let dir: string;
beforeEach(async () => {
  dir = await mkdtemp(path.join(tmpdir(), 'media-'));
});
afterEach(async () => {
  await rm(dir, { recursive: true, force: true });
});

describe('LocalDiskStorage', () => {
  it('guarda y lee bytes con su mime; get de una clave inexistente da null', async () => {
    const s = new LocalDiskStorage(path.join(dir, 'sub'));
    await s.put('a.ogg', new Uint8Array([1, 2, 3]), 'audio/ogg');
    const got = await s.get('a.ogg');
    expect(got?.mime).toBe('audio/ogg');
    expect([...(got?.bytes ?? [])]).toEqual([1, 2, 3]);
    expect(await s.get('nada.ogg')).toBeNull();
  });

  it('rechaza claves con separadores o ..', async () => {
    const s = new LocalDiskStorage(dir);
    for (const k of ['../x', 'a/b', 'a\\b', '..', '']) {
      await expect(s.put(k, new Uint8Array(), 'x/y')).rejects.toThrow('inválida');
      await expect(s.get(k)).rejects.toThrow('inválida');
    }
  });

  it('newMediaKey es UUID más extensión del mime', () => {
    expect(newMediaKey('audio/ogg; codecs=opus')).toMatch(/^[0-9a-f-]{36}\.ogg$/);
    expect(newMediaKey('image/jpeg')).toMatch(/\.jpg$/);
    expect(newMediaKey('foo/bar')).toMatch(/^[0-9a-f-]{36}$/);
  });
});
