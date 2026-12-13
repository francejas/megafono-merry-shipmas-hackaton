import { beforeEach, expect, it, vi } from 'vitest';

const getBoss = vi.hoisted(() => vi.fn());
vi.mock('@/src/jobs/boss', () => ({ QUEUES: {}, getBoss, stopBoss: vi.fn() }));
vi.mock('@/src/jobs/handlers', () => ({ handlers: {} }));
vi.mock('@/src/publish/channel/socket', () => ({ getChannelSocket: vi.fn(), startChannelSocket: vi.fn() }));

beforeEach(() => {
  vi.resetModules();
  // El arranque se corta en el primer paso: alcanza con saber si llegó a conectarse a la cola.
  getBoss.mockReset().mockRejectedValue(new Error('fin de la prueba'));
});

it.each([
  ['web local y base remota: no arranca', 'http://localhost:3000', 'postgres://u:p@db.example.com/x', false],
  ['web pública y base remota: arranca', 'https://x.test', 'postgres://u:p@db.example.com/x', true],
  ['web local y base local: arranca', 'http://localhost:3000', 'postgres://u:p@localhost:5432/x', true],
])('%s', async (_caso, web, base, arranca) => {
  vi.stubEnv('PUBLIC_BASE_URL', web);
  vi.stubEnv('DATABASE_URL', base);
  const exit = vi.spyOn(process, 'exit').mockImplementation(() => undefined as never);
  const error = vi.spyOn(console, 'error').mockImplementation(() => {});
  await import('@/src/worker/main');
  await vi.waitFor(() => expect(exit).toHaveBeenCalledWith(1));
  expect(getBoss).toHaveBeenCalledTimes(arranca ? 1 : 0);
  expect(String(error.mock.calls[0]![1])).toContain(arranca ? 'fin de la prueba' : 'PUBLIC_BASE_URL');
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});
