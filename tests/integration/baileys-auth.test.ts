import { describe, expect, it, vi } from 'vitest';
import { db } from '@/src/db/client';
import { baileysAuth } from '@/src/db/schema';
import { clearPostgresAuthState, loadPostgresAuthState } from '@/src/publish/channel/auth-state';

describe('loadPostgresAuthState', () => {
  it('guarda las credenciales y las recupera después de "reiniciar"', async () => {
    const first = await loadPostgresAuthState();
    const noiseKey = Buffer.from(first.state.creds.noiseKey.private);
    await first.saveCreds();

    const second = await loadPostgresAuthState();
    expect(second.state.creds.registrationId).toBe(first.state.creds.registrationId);
    expect(Buffer.from(second.state.creds.noiseKey.private).equals(noiseKey)).toBe(true);
  });

  it('guarda y lee keys como Buffer, y borra con null', async () => {
    const { state } = await loadPostgresAuthState();
    await state.keys.set({ session: { 'a.1': Buffer.from([1, 2, 3]), 'b.1': Buffer.from([9]) } });
    const got = await state.keys.get('session', ['a.1', 'b.1', 'nope']);
    expect(Buffer.isBuffer(got['a.1'])).toBe(true);
    expect([...got['a.1']!]).toEqual([1, 2, 3]);
    expect(got['nope']).toBeUndefined();

    await state.keys.set({ session: { 'a.1': null } });
    expect(Object.keys(await state.keys.get('session', ['a.1', 'b.1']))).toEqual(['b.1']);
  });

  it('clearPostgresAuthState borra todo baileys_auth', async () => {
    const { state, saveCreds } = await loadPostgresAuthState();
    await saveCreds();
    await state.keys.set({ session: { x: Buffer.from([1]) } });
    await clearPostgresAuthState();
    expect(await db.select().from(baileysAuth)).toHaveLength(0);
  });

  it('un fallo de la base no filtra las credenciales en el error que se relanza', async () => {
    const { saveCreds } = await loadPostgresAuthState();
    const secret = 'SECRETO-private-key-789';
    const err = Object.assign(new Error(`Failed query: insert into "baileys_auth"\nparams: creds,${secret}`), { cause: { code: '08006' } });
    vi.spyOn(db, 'insert').mockImplementationOnce(
      () => ({ values: () => ({ onConflictDoUpdate: () => Promise.reject(err) }) }) as never,
    );
    const thrown = await saveCreds().then(() => null, (e: unknown) => e as Error);
    expect(thrown).toBeInstanceOf(Error);
    expect(thrown!.message).not.toContain(secret);
    expect(thrown!.cause).toBeUndefined();
    vi.restoreAllMocks();
  });
});
