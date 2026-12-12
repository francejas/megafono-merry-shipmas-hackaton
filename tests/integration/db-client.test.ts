import { describe, expect, it, vi } from 'vitest';
import { pool } from '@/src/db/client';

describe('pool de Postgres (D-2)', () => {
  it('un error de un cliente inactivo no tira el proceso y se loguea sin el mensaje crudo', () => {
    const log = vi.spyOn(console, 'error').mockImplementation(() => {});
    const err = Object.assign(new Error('terminating connection: password=SECRETO'), { code: '57P01' });
    // Sin un listener de 'error', emit lanza el error (y en un proceso real lo tira abajo).
    expect(() => pool.emit('error', err)).not.toThrow();
    const logged = log.mock.calls.flat().map(String).join(' ');
    log.mockRestore();
    expect(logged).toContain('57P01');
    expect(logged).not.toContain('SECRETO');
  });
});
