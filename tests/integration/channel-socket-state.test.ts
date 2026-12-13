import { afterEach, describe, expect, it, vi } from 'vitest';
import { getSetting, setSetting } from '@/src/publish/channel/settings';
import { ChannelSocket } from '@/src/publish/channel/socket';
import { ChannelPanel } from '@/app/admin/(panel)/settings/channel-panel';
import { SignOutButton } from '@/app/admin/(panel)/sign-out-button';

const { makeWASocket, loadPostgresAuthState } = vi.hoisted(() => ({ makeWASocket: vi.fn(), loadPostgresAuthState: vi.fn() }));
// Nunca se abre una conexión real a WhatsApp.
vi.mock('baileys', async (original) => ({ ...(await original<typeof import('baileys')>()), makeWASocket }));
vi.mock('@/src/publish/channel/auth-state', () => ({ loadPostgresAuthState, clearPostgresAuthState: vi.fn() }));
// Las escrituras son las reales; el envoltorio solo deja ver en qué orden salen.
vi.mock('@/src/publish/channel/settings', async (original) => {
  const actual = await original<typeof import('@/src/publish/channel/settings')>();
  return { ...actual, setSetting: vi.fn(actual.setSetting) };
});

/** React sin navegador: `render` llama al componente, y el estado se conserva de una llamada a la otra. */
const react = vi.hoisted(() => {
  const state: unknown[] = [];
  let next = 0;
  return {
    useState: (initial: unknown) => {
      const i = next++;
      if (!(i in state)) state[i] = initial;
      return [state[i], (value: unknown) => void (state[i] = value)];
    },
    render: <T>(component: () => T): T => {
      next = 0;
      return component();
    },
    unmount: () => void (state.length = 0),
  };
});
vi.mock('react', async (original) => ({
  ...(await original<typeof import('react')>()),
  useState: react.useState,
  useEffect: (effect: () => void) => effect(),
}));
vi.mock('next/navigation', () => ({ useRouter: () => ({ replace: vi.fn(), refresh: vi.fn() }) }));
const signOut = vi.hoisted(() => vi.fn());
vi.mock('better-auth/react', () => ({ createAuthClient: () => ({ signOut }) }));

afterEach(() => {
  react.unmount();
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  makeWASocket.mockReset();
  loadPostgresAuthState.mockReset();
});

describe('estado del Canal en settings', () => {
  it('setSetting con null borra la clave en vez de violar el NOT NULL de settings.value (23502)', async () => {
    // Sin fila previa (el insert) y con fila previa (el update del onConflict).
    await setSetting('channelQr', null);
    expect(await getSetting('channelQr')).toBeUndefined();
    await setSetting('channelQr', '2@abc,def,ghi');
    await setSetting('channelQr', null);
    expect(await getSetting('channelQr')).toBeUndefined();
  });

  it('con el Canal sin vincular, publicar "disconnected" no falla y borra el QR viejo', async () => {
    const errors = vi.spyOn(console, 'error').mockImplementation(() => {});
    await setSetting('channelStatus', 'qr');
    await setSetting('channelQr', '2@abc,def,ghi');
    // stop() publica 'disconnected' sin QR, igual que start() antes de conectar y el cierre del socket.
    await new ChannelSocket().stop();
    expect(errors).not.toHaveBeenCalled();
    expect(await getSetting('channelStatus')).toBe('disconnected');
    expect(await getSetting('channelQr')).toBeUndefined();
  });

  it('si se frena mientras carga la sesión, no abre la conexión', async () => {
    const socket = new ChannelSocket();
    loadPostgresAuthState.mockImplementation(async () => {
      await socket.stop();
      return { state: {}, saveCreds: vi.fn() };
    });
    await socket.start();
    expect(loadPostgresAuthState).toHaveBeenCalledOnce();
    expect(makeWASocket).not.toHaveBeenCalled();
  });

  it('dos eventos seguidos guardan su estado y su QR sin mezclarse', async () => {
    const on = vi.fn();
    makeWASocket.mockReturnValue({ ev: { on }, end: vi.fn() });
    loadPostgresAuthState.mockResolvedValue({ state: {}, saveCreds: vi.fn() });
    const socket = new ChannelSocket();
    await socket.start();
    vi.mocked(setSetting).mockClear();

    const onUpdate = on.mock.calls.find(([event]) => event === 'connection.update')![1];
    onUpdate({ qr: '2@abc,def,ghi' });
    onUpdate({ connection: 'open' });
    await vi.waitFor(() => expect(setSetting).toHaveBeenCalledTimes(4));
    expect(vi.mocked(setSetting).mock.calls).toEqual([
      ['channelStatus', 'qr'],
      ['channelQr', '2@abc,def,ghi'],
      ['channelStatus', 'connected'],
      ['channelQr', null],
    ]);
    await socket.stop();
  });
});

describe('panel', () => {
  it.each([
    ['disconnected', 3_000],
    ['qr', 3_000],
    ['connected', 30_000],
  ] as const)('con el Canal en "%s" consulta el estado cada %i ms', async (status, every) => {
    const fetch = vi.fn(async () => Response.json({}, { status: 503 }));
    vi.stubGlobal('fetch', fetch);
    vi.useFakeTimers();
    const initial = { status, qrDataUrl: null, lastSentLabel: null, configured: true, autoPublishVehicleTheft: false, channelSendImages: false };
    react.render(() => ChannelPanel({ initial }));
    await vi.advanceTimersByTimeAsync(every - 1);
    expect(fetch).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(every + 1);
    expect(fetch).toHaveBeenCalledTimes(2);
  });

  it('"Salir" se puede volver a tocar si falla la conexión', async () => {
    signOut.mockRejectedValue(new TypeError('Failed to fetch'));
    await react.render(SignOutButton).props.onClick().catch(() => {});
    expect(signOut).toHaveBeenCalledOnce();
    expect(react.render(SignOutButton).props.disabled).toBe(false);
  });
});
