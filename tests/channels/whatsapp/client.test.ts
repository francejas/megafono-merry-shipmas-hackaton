import { describe, expect, it, vi } from 'vitest';
import { contactRecipient, createWhatsAppClient, isBsuid } from '@/src/channels/whatsapp/client';
import { describeError } from '@/src/errors';
import { isTransient } from '@/src/reports/runner';

vi.mock('@/src/config/env', async (orig) => {
  const mod = await orig<typeof import('@/src/config/env')>();
  const fake = { ...mod.env, WA_ACCESS_TOKEN: 'SECRET-TOKEN', WA_PHONE_NUMBER_ID: '123', WA_GRAPH_VERSION: 'v99.0' };
  return { ...mod, env: fake, requireEnv: (k: keyof typeof fake) => mod.requireEnv(k, fake) };
});

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

function setup(res: () => Response = () => json({ messages: [{ id: 'wamid.X' }] })) {
  const fetch = vi.fn(async (_url: string | URL | Request, _init?: RequestInit) => res());
  return { fetch, client: createWhatsAppClient({ fetch: fetch as unknown as typeof globalThis.fetch }) };
}
const sent = (f: ReturnType<typeof setup>['fetch']) => JSON.parse(String(f.mock.calls[0][1]?.body));

describe('WhatsAppClient', () => {
  it('sendText hace POST a la Graph API con Bearer y devuelve el wamid', async () => {
    const { fetch, client } = setup();
    expect(await client.sendText('549', 'hola')).toBe('wamid.X');
    expect(fetch.mock.calls[0][0]).toBe('https://graph.facebook.com/v99.0/123/messages');
    expect((fetch.mock.calls[0][1]?.headers as Record<string, string>).Authorization).toBe('Bearer SECRET-TOKEN');
    expect(sent(fetch)).toMatchObject({ messaging_product: 'whatsapp', to: '549', type: 'text', text: { body: 'hola' } });
  });

  it('a un celular argentino (wa_id 549 + 10 dígitos) le manda sin el 9, como lo acepta la Cloud API', async () => {
    const { fetch, client } = setup();
    await client.sendText('5492231234567', 'hola');
    expect(sent(fetch).to).toBe('542231234567');
  });

  it('saca el 9 argentino en todos los tipos de envío', async () => {
    const { fetch, client } = setup();
    await client.sendButtons('5491112345678', 'ok?', [{ id: 'confirm', title: 'Confirmar' }]);
    await client.sendTemplate('5491112345678', 'vehiculo_visto', ['Güemes 1234', '10/12 12:05']);
    const tos = fetch.mock.calls.map((c) => JSON.parse(String(c[1]?.body)).to);
    expect(tos).toEqual(['541112345678', '541112345678']);
  });

  it('no toca números de otros países ni formatos que no son celular argentino', async () => {
    const { fetch, client } = setup();
    for (const to of ['16315551181', '5215512345678', '542231234567', '54922312345']) await client.sendText(to, 'x');
    const tos = fetch.mock.calls.map((c) => JSON.parse(String(c[1]?.body)).to);
    expect(tos).toEqual(['16315551181', '5215512345678', '542231234567', '54922312345']);
  });

  it('a un BSUID (vecino sin número) le manda con recipient y sin to', async () => {
    const { fetch, client } = setup();
    await client.sendText('AR.1349120865530274191', 'hola');
    await client.sendButtons('AR.1349120865530274191', 'ok?', [{ id: 'confirm', title: 'Confirmar' }]);
    await client.sendTemplate('AR.ENT.11815799212886844830', 'vehiculo_visto', ['Güemes 1234', '10/12 12:05']);
    const bodies = fetch.mock.calls.map((c) => JSON.parse(String(c[1]?.body)));
    expect(bodies.map((b) => b.recipient)).toEqual([
      'AR.1349120865530274191',
      'AR.1349120865530274191',
      'AR.ENT.11815799212886844830',
    ]);
    for (const b of bodies) {
      expect(b).not.toHaveProperty('to');
      expect(b).toMatchObject({ messaging_product: 'whatsapp', recipient_type: 'individual' });
    }
  });

  it('a un número le sigue mandando con to y sin recipient', async () => {
    const { fetch, client } = setup();
    await client.sendText('5492231234567', 'hola');
    expect(sent(fetch)).not.toHaveProperty('recipient');
  });

  it('sendButtons con hasta 3 arma botones de respuesta', async () => {
    const { fetch, client } = setup();
    await client.sendButtons('549', 'ok?', [
      { id: 'confirm', title: 'Confirmar' },
      { id: 'correct', title: 'Corregir' },
    ]);
    const p = sent(fetch);
    expect(p.interactive.type).toBe('button');
    expect(p.interactive.action.buttons).toEqual([
      { type: 'reply', reply: { id: 'confirm', title: 'Confirmar' } },
      { type: 'reply', reply: { id: 'correct', title: 'Corregir' } },
    ]);
  });

  it('un 4º botón pasa a lista', async () => {
    const { fetch, client } = setup();
    await client.sendButtons('549', 'ok?', [
      { id: 'consent_yes', title: 'a' },
      { id: 'consent_no', title: 'b' },
      { id: 'contact_yes', title: 'c' },
      { id: 'contact_no', title: 'd' },
    ]);
    const p = sent(fetch);
    expect(p.interactive.type).toBe('list');
    expect(p.interactive.action.sections[0].rows.map((r: { id: string }) => r.id)).toEqual([
      'consent_yes',
      'consent_no',
      'contact_yes',
      'contact_no',
    ]);
  });

  it('sendTemplate arma el template con parámetros de texto', async () => {
    const { fetch, client } = setup();
    await client.sendTemplate('549', 'aviso', ['Centro', 'hoy']);
    expect(sent(fetch).template).toEqual({
      name: 'aviso',
      language: { code: 'es_AR' },
      components: [
        { type: 'body', parameters: [{ type: 'text', text: 'Centro' }, { type: 'text', text: 'hoy' }] },
      ],
    });
  });

  it('un error no 2xx incluye status y mensaje de Meta, nunca el token; en el log va solo el código de Meta', async () => {
    const { client } = setup(() => json({ error: { message: 'Invalid parameter', code: 131047 } }, 400));
    const err = (await client.sendText('549', 'x').catch((e: Error) => e)) as Error;
    expect(err.message).toContain('400');
    expect(err.message).toContain('Invalid parameter');
    expect(err.message).not.toContain('SECRET-TOKEN');
    expect(describeError(err)).toBe('WhatsAppApiError (131047)');
  });

  it('downloadMedia pide la url y luego los bytes con Bearer', async () => {
    const calls: string[] = [];
    const fetch = vi.fn(async (url: string | URL | Request) => {
      calls.push(String(url));
      return String(url).endsWith('/m1')
        ? json({ url: 'https://cdn.example/file', mime_type: 'audio/ogg' })
        : new Response(new Uint8Array([9, 8]));
    });
    const client = createWhatsAppClient({ fetch: fetch as unknown as typeof globalThis.fetch });
    const r = await client.downloadMedia('m1');
    expect(calls).toEqual(['https://graph.facebook.com/v99.0/m1', 'https://cdn.example/file']);
    expect(r.mimeType).toBe('audio/ogg');
    expect([...r.bytes]).toEqual([9, 8]);
  });

  it('cada llamada lleva un tope de 30 s; si se corta, el error es transitorio', async () => {
    const realTimeout = AbortSignal.timeout.bind(AbortSignal);
    const spy = vi.spyOn(AbortSignal, 'timeout').mockImplementation(() => realTimeout(5));
    const hang = ((_url, init) =>
      new Promise((_, reject) => init?.signal?.addEventListener('abort', () => reject(init.signal!.reason)))) as typeof globalThis.fetch;
    // La URL del archivo llega, pero la descarga queda colgada.
    const hangOnFile: typeof globalThis.fetch = async (url, init) =>
      String(url).endsWith('/m1') ? json({ url: 'https://cdn.example/file' }) : hang(url, init);

    const errors = await Promise.all([
      createWhatsAppClient({ fetch: hang }).sendText('549', 'hola').catch((e: unknown) => e),
      createWhatsAppClient({ fetch: hang }).downloadMedia('m1').catch((e: unknown) => e),
      createWhatsAppClient({ fetch: hangOnFile }).downloadMedia('m1').catch((e: unknown) => e),
    ]);
    expect(errors.map(isTransient)).toEqual([true, true, true]);
    expect(spy.mock.calls).toEqual([[30_000], [30_000], [30_000], [30_000]]);
    spy.mockRestore();
  });
});

describe('isBsuid / contactRecipient', () => {
  it('reconoce BSUID y BSUID padre, no números ni ids de prueba', () => {
    expect(isBsuid('AR.1349120865530274191')).toBe(true);
    expect(isBsuid('US.ENT.11815799212886844830')).toBe(true);
    for (const id of ['5492230000094', 'seed-1', 'ar.123', 'AR.', 'AR.12-34']) expect(isBsuid(id)).toBe(false);
  });
  it('prefiere el número; sin número usa el BSUID; si no hay ninguno, null', () => {
    expect(contactRecipient({ phone: '5492230000094', externalId: 'AR.1349120865530274191' })).toBe('5492230000094');
    expect(contactRecipient({ phone: null, externalId: 'AR.1349120865530274191' })).toBe('AR.1349120865530274191');
    expect(contactRecipient({ phone: null, externalId: 'seed-1' })).toBeNull();
  });
});
