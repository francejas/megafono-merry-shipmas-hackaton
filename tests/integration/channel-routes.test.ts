import { describe, expect, it } from 'vitest';
import { GET as statusRoute } from '@/app/api/admin/channel/status/route';
import { PATCH as settingsRoute } from '@/app/api/admin/settings/route';
import { auth } from '@/src/auth/auth';
import { createAdmin } from '@/src/auth/create-admin';
import { getFlag, setSetting } from '@/src/publish/channel/settings';

const BASE = 'http://localhost:3000';
async function cookie() {
  await createAdmin('ivan@example.com', 'una-clave-larga-123');
  const res = await auth.handler(
    new Request(`${BASE}/api/auth/sign-in/email`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', origin: BASE, 'x-forwarded-for': '10.2.2.2' },
      body: JSON.stringify({ email: 'ivan@example.com', password: 'una-clave-larga-123' }),
    }),
  );
  return res.headers.getSetCookie().map((c) => c.split(';')[0]).join('; ');
}
const patch = (body: unknown, c?: string) =>
  new Request(`${BASE}/api/admin/settings`, {
    method: 'PATCH',
    headers: { 'content-type': 'application/json', origin: BASE, ...(c ? { cookie: c } : {}) },
    body: JSON.stringify(body),
  });

describe('rutas de Canal y ajustes', () => {
  it('status exige sesión', async () => {
    expect((await statusRoute(new Request(`${BASE}/api/admin/channel/status`))).status).toBe(401);
  });

  it('status con sesión devuelve el QR como data URL y no es cacheable', async () => {
    const c = await cookie();
    await setSetting('channelStatus', 'qr');
    await setSetting('channelQr', '2@abc,def,ghi');
    const res = await statusRoute(new Request(`${BASE}/api/admin/channel/status`, { headers: { cookie: c } }));
    expect(res.headers.get('cache-control')).toBe('private, no-store');
    const body = await res.json();
    expect(body.status).toBe('qr');
    expect(body.qrDataUrl).toMatch(/^data:image\/png;base64,/);
    expect(JSON.stringify(body)).not.toContain('2@abc');
  });

  it('PATCH guarda los interruptores', async () => {
    const c = await cookie();
    expect((await settingsRoute(patch({ autoPublishVehicleTheft: true }, c))).status).toBe(200);
    expect(await getFlag('autoPublishVehicleTheft')).toBe(true);
  });

  it('PATCH rechaza campos ajenos, vacíos y sin sesión', async () => {
    const c = await cookie();
    expect((await settingsRoute(patch({ otra: 1 }, c))).status).toBe(400);
    expect((await settingsRoute(patch({}, c))).status).toBe(400);
    expect((await settingsRoute(patch({ channelSendImages: 'si' }, c))).status).toBe(400);
    expect((await settingsRoute(patch({ channelSendImages: true }))).status).toBe(401);
  });
});
