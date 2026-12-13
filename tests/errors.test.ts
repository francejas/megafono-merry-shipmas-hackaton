import { afterEach, describe, expect, it, vi } from 'vitest';
import { describeError } from '@/src/errors';
import { closeEventListener, configureListenerForTests, subscribeEvents } from '@/src/events/listen';

afterEach(() => vi.restoreAllMocks());

const secret = 'Failed query: insert into messages params: CLAVE-SECRETA';

describe('describeError', () => {
  it.each([
    ['sin código, solo el nombre', new TypeError(secret), 'TypeError'],
    ['código propio', Object.assign(new Error(secret), { code: '57P01' }), 'Error (57P01)'],
    ['código de la causa (Drizzle)', new Error(secret, { cause: { code: '23505', detail: secret } }), 'Error (23505)'],
    ['status HTTP', Object.assign(new Error(secret), { status: 503 }), 'Error (503)'],
    ['un status de texto no se muestra', Object.assign(new Error(secret), { status: secret }), 'Error'],
    ['objeto común, como los emite pg-boss', { message: secret, stack: secret, code: '57P01' }, 'object (57P01)'],
    ['texto', secret, 'string'],
    ['nada', undefined, 'undefined'],
  ])('%s', (_case, err, expected) => {
    expect(describeError(err)).toBe(expected);
  });
});

it('el aviso de que LISTEN no conecta lleva el código y no el mensaje del error', async () => {
  const log = vi.spyOn(console, 'error').mockImplementation(() => {});
  configureListenerForTests({
    createClient: () => ({
      connect: async () => Promise.reject(Object.assign(new Error(secret), { code: '57P01' })),
      query: vi.fn(),
      end: async () => {},
      on: vi.fn(),
      removeAllListeners: vi.fn(),
    }),
  });
  try {
    await subscribeEvents(() => {});
    expect(log.mock.calls).toEqual([[expect.any(String), 'Error (57P01)']]);
  } finally {
    await closeEventListener();
    configureListenerForTests();
  }
});
