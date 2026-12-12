import { createHmac } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { eq } from 'drizzle-orm';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { db } from '@/src/db/client';
import { contacts, conversations, messages } from '@/src/db/schema';

vi.mock('@/src/jobs/boss', () => ({ enqueueConversation: vi.fn(async () => {}) }));

import { enqueueConversation } from '@/src/jobs/boss';
import { GET, POST } from '@/app/api/webhooks/whatsapp/route';

const SECRET = 'test-app-secret';
const TOKEN = 'test-verify-token';
const fixture = (name: string) => readFileSync(`tests/fixtures/whatsapp/${name}.json`, 'utf8');
const sign = (body: string) => `sha256=${createHmac('sha256', SECRET).update(body).digest('hex')}`;
const post = (body: string, signature: string | null = sign(body)) =>
  POST(
    new Request('http://localhost/api/webhooks/whatsapp', {
      method: 'POST',
      body,
      headers: signature ? { 'x-hub-signature-256': signature } : {},
    }),
  );
const get = (qs: string) => GET(new Request(`http://localhost/api/webhooks/whatsapp?${qs}`));

beforeEach(() => {
  vi.mocked(enqueueConversation).mockReset();
  vi.mocked(enqueueConversation).mockResolvedValue(undefined);
  vi.restoreAllMocks();
});

describe('POST /api/webhooks/whatsapp', () => {
  it('firma inválida o ausente devuelve 401 y no guarda nada', async () => {
    const body = fixture('text');
    expect((await post(body, 'sha256=' + '0'.repeat(64))).status).toBe(401);
    expect((await post(body, null)).status).toBe(401);
    expect(await db.select().from(messages)).toHaveLength(0);
    expect(await db.select().from(contacts)).toHaveLength(0);
    expect(enqueueConversation).not.toHaveBeenCalled();
  });

  it('JSON inválido con firma válida devuelve 400', async () => {
    expect((await post('no es json')).status).toBe(400);
  });

  it('un texto válido crea contacto, conversación y mensaje, y encola una vez', async () => {
    const res = await post(fixture('text'));
    expect(res.status).toBe(200);

    const [contact] = await db.select().from(contacts);
    expect(contact).toMatchObject({
      channel: 'whatsapp',
      externalId: '5492230000094',
      phone: '5492230000094',
      displayName: 'Juana Pérez',
    });
    const [conv] = await db.select().from(conversations);
    expect(conv.contactId).toBe(contact.id);
    expect(conv.lastInboundAt).toEqual(new Date(1765360000 * 1000));
    const [msg] = await db.select().from(messages);
    expect(msg).toMatchObject({
      conversationId: conv.id,
      direction: 'in',
      externalId: 'wamid.text',
      kind: 'text',
      text: 'Me robaron la bici en Güemes',
      mediaKey: null,
    });
    expect(msg.raw).toMatchObject({ id: 'wamid.text' });
    expect(enqueueConversation).toHaveBeenCalledTimes(1);
    expect(enqueueConversation).toHaveBeenCalledWith(conv.id);
  });

  it('ignora un wamid repetido: una fila, pero re-encola la conversación', async () => {
    const body = fixture('text');
    expect((await post(body)).status).toBe(200);
    expect((await post(body)).status).toBe(200);
    expect(await db.select().from(messages)).toHaveLength(1);
    const [conv] = await db.select().from(conversations);
    expect(enqueueConversation).toHaveBeenCalledTimes(2);
    expect(enqueueConversation).toHaveBeenNthCalledWith(1, conv.id);
    expect(enqueueConversation).toHaveBeenNthCalledWith(2, conv.id);
  });

  it('si falla un mensaje posterior del lote, igual encola las conversaciones ya confirmadas', async () => {
    const payload = JSON.parse(fixture('text'));
    const value = payload.entry[0].changes[0].value;
    value.messages.push({ ...value.messages[0], from: '5492230000095', id: 'wamid.otro' });
    const real = db.transaction.bind(db);
    let calls = 0;
    vi.spyOn(db, 'transaction').mockImplementation(((...args: Parameters<typeof real>) => {
      if (++calls === 2) return Promise.reject(new Error('db caída'));
      return real(...args);
    }) as typeof db.transaction);

    await expect(post(JSON.stringify(payload))).rejects.toThrow('db caída');
    const [conv] = await db.select().from(conversations);
    expect(enqueueConversation).toHaveBeenCalledTimes(1);
    expect(enqueueConversation).toHaveBeenCalledWith(conv.id);
  });

  it('si falla el encolado responde 500 y el reintento vuelve a encolar', async () => {
    vi.mocked(enqueueConversation).mockRejectedValueOnce(new Error('boss caído'));
    const body = fixture('text');
    await expect(post(body)).rejects.toThrow('boss caído');
    expect(await db.select().from(messages)).toHaveLength(1);
    expect((await post(body)).status).toBe(200);
    expect(await db.select().from(messages)).toHaveLength(1);
    expect(enqueueConversation).toHaveBeenCalledTimes(2);
  });

  it('reutiliza la conversación y actualiza el nombre del contacto', async () => {
    await post(fixture('text'));
    await post(fixture('location').replace('Juana Pérez', 'Juana P.'));
    expect(await db.select().from(conversations)).toHaveLength(1);
    expect(await db.select().from(messages)).toHaveLength(2);
    const [contact] = await db.select().from(contacts);
    expect(contact.displayName).toBe('Juana P.');
    const [loc] = await db.select().from(messages).where(eq(messages.kind, 'location'));
    expect(loc.location).toEqual({ lat: -38.0055, lng: -57.5426, name: 'Plaza Mitre', address: 'San Martín 2500' });
  });

  it('un vecino sin número (nombre de usuario) se guarda por su BSUID y sin teléfono', async () => {
    expect((await post(fixture('text-sin-numero'))).status).toBe(200);
    const [contact] = await db.select().from(contacts);
    expect(contact).toMatchObject({
      channel: 'whatsapp',
      externalId: 'AR.1349120865530274191',
      phone: null,
      displayName: 'Juana Pérez',
    });
    const [conv] = await db.select().from(conversations);
    expect(conv.contactId).toBe(contact.id);
    const [msg] = await db.select().from(messages);
    expect(msg).toMatchObject({ conversationId: conv.id, externalId: 'wamid.text-sin-numero', text: 'Era una bici roja' });
    expect(enqueueConversation).toHaveBeenCalledWith(conv.id);
  });

  it('un contacto guardado por número pasa al BSUID sin duplicarse, y sigue siendo el mismo sin número', async () => {
    await post(fixture('text'));
    await post(fixture('text-bsuid'));
    let all = await db.select().from(contacts);
    expect(all).toHaveLength(1);
    expect(all[0]).toMatchObject({ externalId: 'AR.1349120865530274191', phone: '5492230000094' });

    await post(fixture('text-sin-numero'));
    all = await db.select().from(contacts);
    expect(all).toHaveLength(1);
    expect(all[0]).toMatchObject({ externalId: 'AR.1349120865530274191', phone: '5492230000094', displayName: 'Juana Pérez' });
    expect(await db.select().from(conversations)).toHaveLength(1);
    expect(await db.select().from(messages)).toHaveLength(3);
  });

  it('primero sin número y después con número: completa el teléfono del mismo contacto', async () => {
    await post(fixture('text-sin-numero'));
    await post(fixture('text-bsuid'));
    const all = await db.select().from(contacts);
    expect(all).toHaveLength(1);
    expect(all[0]).toMatchObject({ externalId: 'AR.1349120865530274191', phone: '5492230000094' });
    expect(await db.select().from(conversations)).toHaveLength(1);
  });

  it('un mensaje solo con número de un contacto que ya pasó al BSUID cae en el mismo contacto', async () => {
    await post(fixture('text-bsuid'));
    await post(fixture('text'));
    const all = await db.select().from(contacts);
    expect(all).toHaveLength(1);
    expect(all[0]!.externalId).toBe('AR.1349120865530274191');
    expect(await db.select().from(conversations)).toHaveLength(1);
    expect(await db.select().from(messages)).toHaveLength(2);
  });

  it('otro BSUID con el mismo número es otro contacto (número reasignado)', async () => {
    await post(fixture('text-bsuid'));
    await post(fixture('text-bsuid').replaceAll('AR.1349120865530274191', 'AR.777').replace('wamid.text-bsuid', 'wamid.otro'));
    const all = await db.select().from(contacts);
    expect(all.map((c) => c.externalId).sort()).toEqual(['AR.1349120865530274191', 'AR.777']);
  });

  it('contacto bloqueado por BSUID: no guarda el mensaje sin número', async () => {
    await db.insert(contacts).values({ channel: 'whatsapp', externalId: 'AR.1349120865530274191', blocked: true });
    expect((await post(fixture('text-sin-numero'))).status).toBe(200);
    expect(await db.select().from(messages)).toHaveLength(0);
    expect(enqueueConversation).not.toHaveBeenCalled();
  });

  it('contacto bloqueado: 200, no guarda mensaje y no encola', async () => {
    await db.insert(contacts).values({ channel: 'whatsapp', externalId: '5492230000094', blocked: true });
    expect((await post(fixture('text'))).status).toBe(200);
    expect(await db.select().from(messages)).toHaveLength(0);
    expect(await db.select().from(conversations)).toHaveLength(0);
    expect(enqueueConversation).not.toHaveBeenCalled();
  });

  it('payload solo de statuses: 200 sin guardar ni encolar', async () => {
    expect((await post(fixture('status'))).status).toBe(200);
    expect(await db.select().from(messages)).toHaveLength(0);
    expect(await db.select().from(contacts)).toHaveLength(0);
    expect(enqueueConversation).not.toHaveBeenCalled();
  });

  it('varios mensajes de una conversación encolan una sola vez', async () => {
    const payload = JSON.parse(fixture('text'));
    const first = payload.entry[0].changes[0].value.messages[0];
    payload.entry[0].changes[0].value.messages.push({ ...first, id: 'wamid.text2' });
    expect((await post(JSON.stringify(payload))).status).toBe(200);
    expect(await db.select().from(messages)).toHaveLength(2);
    expect(enqueueConversation).toHaveBeenCalledTimes(1);
  });

  it('un botón se encola sin espera; un texto mantiene la ventana de silencio', async () => {
    expect((await post(fixture('button'))).status).toBe(200);
    const [conv] = await db.select().from(conversations);
    expect(enqueueConversation).toHaveBeenCalledTimes(1);
    expect(enqueueConversation).toHaveBeenCalledWith(conv.id, 0);
    vi.mocked(enqueueConversation).mockClear();
    expect((await post(fixture('text'))).status).toBe(200);
    expect(enqueueConversation).toHaveBeenCalledTimes(1);
    expect(enqueueConversation).toHaveBeenCalledWith(conv.id);
  });

  it('un botón después de un texto en el mismo lote adelanta todo a ya', async () => {
    const payload = JSON.parse(fixture('text'));
    const button = JSON.parse(fixture('button')).entry[0].changes[0].value.messages[0];
    payload.entry[0].changes[0].value.messages.push(button);
    expect((await post(JSON.stringify(payload))).status).toBe(200);
    const [conv] = await db.select().from(conversations);
    expect(vi.mocked(enqueueConversation).mock.calls).toEqual([[conv.id], [conv.id, 0]]);
  });

  it('un botón repetido (mismo wamid) re-encola sin espera', async () => {
    expect((await post(fixture('button'))).status).toBe(200);
    expect((await post(fixture('button'))).status).toBe(200);
    expect(await db.select().from(messages)).toHaveLength(1);
    expect(vi.mocked(enqueueConversation).mock.calls.map((c) => c[1])).toEqual([0, 0]);
  });
});

describe('GET /api/webhooks/whatsapp', () => {
  it('con el token correcto devuelve el challenge', async () => {
    const res = await get(`hub.mode=subscribe&hub.verify_token=${TOKEN}&hub.challenge=12345`);
    expect(res.status).toBe(200);
    expect(await res.text()).toBe('12345');
  });
  it('con token incorrecto devuelve 403', async () => {
    expect((await get('hub.mode=subscribe&hub.verify_token=mal&hub.challenge=12345')).status).toBe(403);
  });
});
