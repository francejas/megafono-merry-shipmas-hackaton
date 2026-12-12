import { afterEach, describe, expect, it, vi } from 'vitest';
import { getSetting, setSetting } from '@/src/publish/channel/settings';
import { ChannelSocket } from '@/src/publish/channel/socket';

afterEach(() => vi.restoreAllMocks());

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
});
