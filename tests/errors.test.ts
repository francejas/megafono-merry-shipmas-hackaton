import { afterEach, describe, expect, it, vi } from 'vitest';
import { describeError, isNetworkError } from '@/src/errors';
import { closeEventListener, configureListenerForTests, subscribeEvents } from '@/src/events/listen';
import { enqueueJob } from '@/src/jobs/boss';
import { enqueueAfterCommit } from '@/src/jobs/enqueue';

vi.mock('@/src/jobs/boss', () => ({ enqueueJob: vi.fn() }));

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

describe('isNetworkError', () => {
  it.each([
    ['fetch failed', new TypeError('fetch failed'), true],
    ['causa con código de red', new Error('x', { cause: { code: 'ECONNRESET' } }), true],
    ['tope de tiempo', new DOMException('x', 'TimeoutError'), true],
    ['llamada cortada', new DOMException('x', 'AbortError'), true],
    ['un TypeError común es un bug', new TypeError('x is undefined'), false],
    ['un objeto que no es Error', { name: 'TimeoutError' }, false],
  ])('%s', (_case, err, expected) => {
    expect(isNetworkError(err)).toBe(expected);
  });
});

it('enqueueAfterCommit: un fallo se loguea sin el mensaje y no frena a los demás trabajos', async () => {
  const log = vi.spyOn(console, 'error').mockImplementation(() => {});
  vi.mocked(enqueueJob).mockRejectedValueOnce(Object.assign(new Error(secret), { code: '57P01' }));
  const failed = { queue: 'derive-media', data: { reportId: 'r1' } } as const;
  await enqueueAfterCommit([failed, { queue: 'publish-channel', data: { publicationId: 'p1' } }]);
  expect(vi.mocked(enqueueJob).mock.calls.map(([queue]) => queue)).toEqual(['derive-media', 'publish-channel']);
  expect(log.mock.calls).toEqual([['[jobs] no se pudo encolar', { ...failed, error: 'Error (57P01)' }]]);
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
