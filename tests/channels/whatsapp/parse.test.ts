import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { parseWhatsAppWebhook } from '@/src/channels/whatsapp/parse';

const load = (name: string): unknown =>
  JSON.parse(readFileSync(`tests/fixtures/whatsapp/${name}.json`, 'utf8'));
type Value = { messages: Record<string, unknown>[]; contacts?: unknown[] };
/** Copia de un fixture y su `value`, para modificarlo en el test. */
const edit = (name: string) => {
  const body = structuredClone(load(name)) as { entry: { changes: { value: Value }[] }[] };
  return { body, value: body.entry[0]!.changes[0]!.value };
};

describe('parseWhatsAppWebhook', () => {
  it('texto', () => {
    const [m] = parseWhatsAppWebhook(load('text'));
    expect(m).toMatchObject({
      channel: 'whatsapp',
      externalId: 'wamid.text',
      phone: '5492230000094',
      profileName: 'Juana Pérez',
      kind: 'text',
      text: 'Me robaron la bici en Güemes',
    });
    expect(m.userId).toBeUndefined();
    expect(m.timestamp).toEqual(new Date(1765360000 * 1000));
  });
  it('texto con número y BSUID trae los dos', () => {
    const [m] = parseWhatsAppWebhook(load('text-bsuid'));
    expect(m).toMatchObject({
      externalId: 'wamid.text-bsuid',
      phone: '5492230000094',
      userId: 'AR.1349120865530274191',
      profileName: 'Juana Pérez',
      kind: 'text',
      text: 'Fue en Güemes y Alberti',
    });
  });
  it('vecino con nombre de usuario: sin from ni wa_id, se identifica por el BSUID', () => {
    const [m] = parseWhatsAppWebhook(load('text-sin-numero'));
    expect(m).toMatchObject({
      externalId: 'wamid.text-sin-numero',
      userId: 'AR.1349120865530274191',
      profileName: 'Juana Pérez',
      kind: 'text',
      text: 'Era una bici roja',
    });
    expect(m.phone).toBeUndefined();
  });
  it('un botón sin número también se procesa', () => {
    const { body, value } = edit('button');
    delete value.messages[0]!.from;
    value.messages[0]!.from_user_id = 'AR.99';
    value.contacts = [{ profile: { name: 'Pepe' }, user_id: 'AR.99' }];
    expect(parseWhatsAppWebhook(body)[0]).toMatchObject({ kind: 'button', buttonId: 'consent_yes', userId: 'AR.99', profileName: 'Pepe' });
  });
  it('completa el número o el BSUID que falte en el mensaje con el bloque contacts', () => {
    const { body, value } = edit('text-bsuid');
    delete value.messages[0]!.from_user_id;
    expect(parseWhatsAppWebhook(body)[0]).toMatchObject({ phone: '5492230000094', userId: 'AR.1349120865530274191' });
  });
  it('sin from ni from_user_id el mensaje se ignora', () => {
    const { body, value } = edit('text-sin-numero');
    delete value.messages[0]!.from_user_id;
    expect(parseWhatsAppWebhook(body)).toEqual([]);
  });
  it('audio (nota de voz)', () => {
    const [m] = parseWhatsAppWebhook(load('audio'));
    expect(m).toMatchObject({ kind: 'audio', mediaId: 'media-aud-1', mimeType: 'audio/ogg; codecs=opus' });
  });
  it('imagen con caption', () => {
    const [m] = parseWhatsAppWebhook(load('image'));
    expect(m).toMatchObject({ kind: 'image', mediaId: 'media-img-1', mimeType: 'image/jpeg', text: 'Así quedó el auto' });
  });
  it('ubicación con lat/lng', () => {
    const [m] = parseWhatsAppWebhook(load('location'));
    expect(m.kind).toBe('location');
    expect(m.location).toEqual({ lat: -38.0055, lng: -57.5426, name: 'Plaza Mitre', address: 'San Martín 2500' });
  });
  it('botón', () => {
    const [m] = parseWhatsAppWebhook(load('button'));
    expect(m).toMatchObject({ kind: 'button', buttonId: 'consent_yes', text: 'Sí, acepto' });
  });
  it('list_reply cuenta como botón', () => {
    const body = structuredClone(load('button')) as any;
    body.entry[0].changes[0].value.messages[0].interactive = {
      type: 'list_reply',
      list_reply: { id: 'opt_1', title: 'Opción 1' },
    };
    expect(parseWhatsAppWebhook(body)[0]).toMatchObject({ kind: 'button', buttonId: 'opt_1', text: 'Opción 1' });
  });
  it('ignora statuses, tipos no soportados y basura', () => {
    expect(parseWhatsAppWebhook(load('status'))).toEqual([]);
    const body = structuredClone(load('text')) as any;
    body.entry[0].changes[0].value.messages[0] = { from: '1', id: 'w', timestamp: '1', type: 'sticker', sticker: {} };
    expect(parseWhatsAppWebhook(body)).toEqual([]);
    expect(parseWhatsAppWebhook(null)).toEqual([]);
    expect(parseWhatsAppWebhook({ entry: 'x' })).toEqual([]);
  });
});
