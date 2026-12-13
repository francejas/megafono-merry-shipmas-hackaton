import { eq } from 'drizzle-orm';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { WhatsAppApiError, type WhatsAppClient } from '@/src/channels/whatsapp/client';
import { db } from '@/src/db/client';
import { contacts, conversations, messages, reportMedia, reports } from '@/src/db/schema';
import type { ButtonId } from '@/src/domain/conversation';
import type { GeocodeResult } from '@/src/geocode/geocode';
import { LlmUnavailableError } from '@/src/llm/extract';
import type { Extraction } from '@/src/llm/schema';
import type { MediaStorage } from '@/src/media/storage';
import { answerPlateQuery } from '@/src/reports/repo';
import { getPublicReport, listPublicReports } from '@/src/reports/public';
import { loadQueue } from '@/src/reports/queue';
import { runConversation, type RunnerDeps } from '@/src/reports/runner';

vi.mock('@/src/jobs/boss', async (orig) => ({
  ...(await orig<typeof import('@/src/jobs/boss')>()),
  enqueueJob: vi.fn(async () => {}),
}));
import { QUEUES, enqueueJob } from '@/src/jobs/boss';

const PHONE = '5492230000094';
const FALLBACK = 'No pude procesar tu mensaje. Probá escribirlo de nuevo o elegí *Hablar con un administrador*.';

type Call = { method: string; to: string; text: string; buttons?: string[] };

function fakeWa() {
  const calls: Call[] = [];
  let n = 0;
  const wa: WhatsAppClient = {
    sendText: async (to, text) => (calls.push({ method: 'sendText', to, text }), `wamid.out${++n}`),
    sendButtons: async (to, text, buttons) => (
      calls.push({ method: 'sendButtons', to, text, buttons: buttons.map((b) => b.id) }), `wamid.out${++n}`
    ),
    sendTemplate: async (to, name) => (calls.push({ method: 'sendTemplate', to, text: name }), `wamid.out${++n}`),
    downloadMedia: vi.fn(async () => ({ bytes: new Uint8Array([1, 2, 3]), mimeType: 'audio/ogg' })),
  };
  return { wa, calls };
}

function fakeStorage() {
  const files = new Map<string, { bytes: Uint8Array; mime: string }>();
  const storage: MediaStorage = {
    put: async (k, bytes, mime) => void files.set(k, { bytes, mime }),
    get: async (k) => files.get(k) ?? null,
    delete: async (k) => void files.delete(k),
  };
  return { storage, files };
}

const X = (o: Partial<Extraction> = {}): Extraction => ({
  intent: 'report',
  category: 'robo',
  subtype: 'bicicleta',
  occurredAt: new Date(Date.now() - 3600_000).toISOString(),
  locationText: 'Güemes 1234',
  summary: 'Robo de bicicleta en Güemes.',
  neutralDescription: 'Les robaron una bicicleta en Güemes.',
  missingFields: [],
  sensitive: false,
  sensitiveReasons: [],
  emergencyNow: false,
  platesInImages: [],
  foreignWatermark: false,
  transcripts: [],
  ...o,
});

const GEO: GeocodeResult = { lat: -38.0, lng: -57.55, label: 'Güemes 1234, Mar del Plata', confidence: 0.9, source: 'google' };

let seq = 0;
let convId: string;
let contactId: string;
let ext: ReturnType<typeof vi.fn>;
let geo: ReturnType<typeof vi.fn>;
let w: ReturnType<typeof fakeWa>;
let st: ReturnType<typeof fakeStorage>;
let nowFn: () => Date;

const deps = (): RunnerDeps => ({
  wa: w.wa,
  storage: st.storage,
  extract: ext as unknown as RunnerDeps['extract'],
  geocode: geo as unknown as RunnerDeps['geocode'],
  now: () => nowFn(),
});
const run = (extra: Partial<RunnerDeps> = {}) => runConversation(convId, { ...deps(), ...extra });

async function inbound(kind: 'text' | 'audio' | 'location', fields: Partial<typeof messages.$inferInsert>, raw: unknown) {
  const [m] = await db
    .insert(messages)
    .values({ conversationId: convId, direction: 'in', externalId: `wamid.in${++seq}`, kind, raw, ...fields })
    .returning();
  return m;
}
const say = (text: string) => inbound('text', { text }, { type: 'text', text: { body: text } });
const tap = (id: ButtonId) =>
  db.insert(messages).values({
    conversationId: convId,
    direction: 'in',
    externalId: `wamid.in${++seq}`,
    kind: 'button',
    raw: { type: 'interactive', interactive: { type: 'button_reply', button_reply: { id, title: id } } },
  });
async function press(id: ButtonId) {
  await tap(id);
  await run();
}
const getConv = async () => (await db.select().from(conversations).where(eq(conversations.id, convId)))[0];
const allReports = () => db.select().from(reports);

beforeEach(async () => {
  vi.mocked(enqueueJob).mockReset();
  vi.mocked(enqueueJob).mockResolvedValue(undefined);
  nowFn = () => new Date();
  w = fakeWa();
  st = fakeStorage();
  ext = vi.fn(async () => X());
  geo = vi.fn(async () => GEO);
  const [c] = await db.insert(contacts).values({ channel: 'whatsapp', externalId: PHONE, phone: PHONE }).returning();
  contactId = c.id;
  const [cv] = await db.insert(conversations).values({ contactId, channel: 'whatsapp' }).returning();
  convId = cv.id;
});

/** Lleva la conversación hasta publicar: texto, confirmar y consentir. */
async function publish(consent: ButtonId = 'consent_yes') {
  await say('Me robaron la bici en Güemes');
  await run();
  await press('confirm');
  await press(consent);
}

describe('runConversation', () => {
  it('a un vecino sin número (solo BSUID) le responde a su BSUID', async () => {
    await db.update(contacts).set({ externalId: 'AR.1349120865530274191', phone: null }).where(eq(contacts.id, contactId));
    await say('Me robaron la bici en Güemes');
    await run();
    expect(w.calls[0]).toMatchObject({ method: 'sendButtons', to: 'AR.1349120865530274191' });
  });

  it('flujo completo: ficha, confirmar, consentir y publicar con el link', async () => {
    await say('Me robaron la bici en Güemes');
    await run();

    expect(w.calls).toHaveLength(1);
    expect(w.calls[0]).toMatchObject({ method: 'sendButtons', to: PHONE, buttons: ['confirm', 'correct', 'admin'] });
    expect(w.calls[0].text).toContain('Robo de bicicleta en Güemes.');
    expect(w.calls[0].text).toContain('"Me robaron la bici en Güemes"');
    expect(geo).toHaveBeenCalledWith('Güemes 1234');
    expect((await getConv()).state).toBe('awaiting_confirmation');

    await press('confirm');
    expect(w.calls[1]).toMatchObject({ method: 'sendButtons', buttons: ['consent_yes', 'consent_no'] });
    expect((await getConv()).state).toBe('awaiting_consent');

    await press('consent_yes');
    const [report] = await allReports();
    expect(report).toMatchObject({
      status: 'visible',
      category: 'robo',
      subtype: 'bicicleta',
      contactId,
      originalText: 'Me robaron la bici en Güemes',
      originalConsent: 'with_name',
      lat: GEO.lat,
      addressText: GEO.label,
      urgent: false,
    });
    const last = w.calls[w.calls.length - 1];
    expect(last.method).toBe('sendText');
    expect(last.text).toContain(`http://localhost:3000/r/${report.id}`);

    const conv = await getConv();
    expect(conv).toMatchObject({ state: 'idle', draft: null, draftStartedAt: null });
    const outs = await db.select().from(messages).where(eq(messages.direction, 'out'));
    expect(outs.map((m) => m.externalId).sort()).toEqual(['wamid.out1', 'wamid.out2', 'wamid.out3']);
  });

  it('un mensaje sensible crea el reporte como held', async () => {
    ext.mockResolvedValue(X({ sensitive: true, sensitiveReasons: ['accuses_person'] }));
    await publish();
    const [report] = await allReports();
    expect(report.status).toBe('held');
    expect(report.sensitiveReasons).toEqual(['accuses_person']);
  });

  it('sin nombre: el original guardado no lo trae y el resumen público tampoco', async () => {
    ext.mockResolvedValue(
      X({
        authorNameInText: 'Juana',
        summary: 'Juana denuncia robo de bicicleta en Güemes.',
        neutralDescription: 'Robo de bicicleta. Lo cuenta Juana.',
      }),
    );
    await say('Soy Juana, me robaron la bici en Güemes');
    await run();
    await press('confirm');
    expect(w.calls[1].buttons).toEqual(['consent_with_name', 'consent_without_name', 'consent_no']);
    await press('consent_without_name');
    const [report] = await allReports();
    expect(report.originalConsent).toBe('without_name');
    expect(report.originalText).not.toMatch(/juana/i);
    expect(report.originalText).toBe('Soy, me robaron la bici en Güemes');
    expect(report.summary).not.toMatch(/juana/i);
    expect(report.neutralDescription).not.toMatch(/juana/i);
  });

  it('con el nombre autorizado el original queda textual, pero el resumen público nunca lo lleva', async () => {
    ext.mockResolvedValue(X({ authorNameInText: 'Juana', summary: 'Juana vio un robo de bicicleta.' }));
    await say('Soy Juana, me robaron la bici');
    await run();
    await press('confirm');
    await press('consent_with_name');
    const [report] = await allReports();
    expect(report.originalText).toBe('Soy Juana, me robaron la bici');
    expect(report.summary).not.toMatch(/juana/i);
  });

  it('con botPausedUntil en el futuro no envía nada ni consume mensajes', async () => {
    await db
      .update(conversations)
      .set({ botPausedUntil: new Date(Date.now() + 3600_000), state: 'handoff' })
      .where(eq(conversations.id, convId));
    await say('hola, ¿hay alguien?');
    await run();
    expect(w.calls).toHaveLength(0);
    expect(ext).not.toHaveBeenCalled();
    const [m] = await db.select().from(messages);
    expect(m.processedAt).toBeNull();
  });

  it('una pausa vencida vuelve a idle y no procesa lo escrito durante la pausa', async () => {
    const past = new Date(Date.now() - 1000);
    await say('mensaje durante la pausa');
    await db
      .update(conversations)
      .set({ botPausedUntil: past, state: 'handoff', failedAttempts: 2 })
      .where(eq(conversations.id, convId));
    await db.update(messages).set({ createdAt: new Date(past.getTime() - 5000) });
    await say('Me robaron la bici en Güemes');
    await run();
    expect(ext).toHaveBeenCalledTimes(1);
    expect(w.calls).toHaveLength(1);
    expect(w.calls[0].buttons).toContain('confirm');
    expect(await getConv()).toMatchObject({ state: 'awaiting_confirmation', botPausedUntil: null, failedAttempts: 0 });
  });

  it('un contacto bloqueado no recibe nada', async () => {
    await db.update(contacts).set({ blocked: true }).where(eq(contacts.id, contactId));
    await say('Me robaron la bici');
    await run();
    expect(w.calls).toHaveLength(0);
    expect(ext).not.toHaveBeenCalled();
    expect((await db.select().from(messages))[0].processedAt).not.toBeNull();
  });

  it('descarga el audio, lo guarda en MediaStorage y su transcripción va en originalText', async () => {
    const audio = await inbound('audio', {}, { type: 'audio', audio: { id: 'media-1', mime_type: 'audio/ogg' } });
    ext.mockImplementation(async (input: { messages: { id: string; mediaBytes?: Uint8Array }[] }) => {
      expect(input.messages[0].mediaBytes).toEqual(new Uint8Array([1, 2, 3]));
      return X({ transcripts: [{ messageId: input.messages[0].id, text: 'me robaron la bici en Güemes' }] });
    });
    await run();
    expect(w.wa.downloadMedia).toHaveBeenCalledWith('media-1');

    const [stored] = await db.select().from(messages).where(eq(messages.id, audio.id));
    expect(stored.mediaKey).toMatch(/\.ogg$/);
    expect(st.files.get(stored.mediaKey!)?.mime).toBe('audio/ogg');
    expect(stored.transcript).toBe('me robaron la bici en Güemes');
    expect(w.calls[0].text).toContain('Transcripción del audio: me robaron la bici en Güemes');

    await press('confirm');
    await press('consent_yes');
    const [report] = await allReports();
    expect(report.originalText).toBe('Transcripción del audio: me robaron la bici en Güemes');
    const media = await db.select().from(reportMedia);
    expect(media).toHaveLength(1);
    expect(media[0]).toMatchObject({ reportId: report.id, kind: 'audio', originalKey: stored.mediaKey });
  });

  it('una ubicación compartida usa sus coordenadas con confianza 1 y no geocodifica', async () => {
    await inbound('location', { location: { lat: -38.01, lng: -57.56, name: 'Plaza Mitre' } }, { type: 'location' });
    ext.mockResolvedValue(X({ locationText: undefined }));
    await run();
    expect(geo).not.toHaveBeenCalled();
    expect(w.calls[0].text).toContain('Plaza Mitre');
    await press('confirm');
    await press('consent_yes');
    const [report] = await allReports();
    expect(report).toMatchObject({ lat: -38.01, lng: -57.56, locationConfidence: 1, addressText: 'Plaza Mitre' });
  });

  it('admin_request pausa el bot unas 24 h y encola send-push', async () => {
    ext.mockResolvedValue(X({ intent: 'admin_request' }));
    await say('quiero hablar con una persona');
    await run();
    const conv = await getConv();
    expect(conv.state).toBe('handoff');
    const ms = conv.botPausedUntil!.getTime() - Date.now();
    expect(ms).toBeGreaterThan(23.9 * 3600_000);
    expect(ms).toBeLessThanOrEqual(24 * 3600_000);
    expect(enqueueJob).toHaveBeenCalledWith(QUEUES.sendPush, { kind: 'handoff', conversationId: convId });
    expect(w.calls.map((c) => c.method)).toEqual(['sendText']);
    expect(w.calls[0].text).toContain('admin');
  });

  it('lo que sigue a un handoff en la misma tanda queda procesado, sin IA ni respuesta', async () => {
    await tap('admin');
    await say('¿me leen?');
    await run();
    expect(ext).not.toHaveBeenCalled();
    expect(w.calls.map((c) => c.text)).toEqual([expect.stringContaining('un admin te va a contestar')]);
    expect((await db.select().from(messages)).every((m) => m.processedAt !== null)).toBe(true);
  });

  it('resolved marca como resuelto el último reporte activo del contacto', async () => {
    await publish();
    const [report] = await allReports();
    ext.mockResolvedValue(X({ intent: 'resolved' }));
    await say('apareció mi bici!');
    await run();
    const [after] = await allReports();
    expect(after.id).toBe(report.id);
    expect(after.status).toBe('resolved');
    expect(after.resolvedAt).not.toBeNull();
    expect(w.calls[w.calls.length - 1].text).toContain('resuelto');
  });

  it('resolver un held no lo hace público: sigue held, con resolvedAt, fuera del mapa y en la cola (R25)', async () => {
    ext.mockResolvedValue(X({ sensitive: true, sensitiveReasons: ['accuses_person'] }));
    await publish();
    const [report] = await allReports();
    expect(report.status).toBe('held');
    ext.mockResolvedValue(X({ intent: 'resolved' }));
    await say('ya apareció, gracias');
    await run();
    const [after] = await allReports();
    expect(after.status).toBe('held');
    expect(after.resolvedAt).not.toBeNull();
    expect(w.calls[w.calls.length - 1].text).toContain('resuelto');
    expect(await listPublicReports()).toEqual([]);
    expect(await getPublicReport(after.id)).toBeNull();
    expect((await loadQueue('pendientes')).items.map((i) => i.id)).toEqual([after.id]);
  });

  it('el resumen y la descripción se guardan sin teléfonos ni emails del vecino (R28)', async () => {
    ext.mockResolvedValue(
      X({
        category: 'mascota',
        subtype: undefined,
        summary: 'Se perdió un perro marrón, avisar al 223 555-1234.',
        neutralDescription: 'Perro marrón perdido. Contacto: vecina@mail.com o +54 9 223 555 1234.',
      }),
    );
    await say('Se perdió mi perro');
    await run();
    await press('confirm');
    await press('consent_yes');
    await press('contact_no');
    const [r] = await allReports();
    expect(r.summary).toBe('Se perdió un perro marrón, avisar al [dato oculto].');
    expect(r.neutralDescription).toBe('Perro marrón perdido. Contacto: [dato oculto] o [dato oculto].');
  });

  it('resolved sin reportes activos responde que no entendió', async () => {
    ext.mockResolvedValue(X({ intent: 'resolved' }));
    await say('apareció mi bici!');
    await run();
    expect(w.calls[0].text).toContain('No te entendí');
  });

  it('es idempotente: una segunda corrida sin mensajes nuevos no envía nada', async () => {
    await say('Me robaron la bici en Güemes');
    await run();
    await run();
    expect(w.calls).toHaveLength(1);
    expect(ext).toHaveBeenCalledTimes(1);
  });

  it('si Gemini no está disponible deja los mensajes sin procesar y relanza', async () => {
    ext.mockRejectedValue(new LlmUnavailableError('caído'));
    await say('Me robaron la bici');
    await expect(run()).rejects.toBeInstanceOf(LlmUnavailableError);
    expect(w.calls).toHaveLength(0);
    const [m] = await db.select().from(messages);
    expect(m.processedAt).toBeNull();

    ext.mockResolvedValue(X());
    await run();
    expect(w.calls).toHaveLength(1);
  });

  it('mascota: la pregunta de contacto llega recién después de responder la del texto', async () => {
    ext.mockResolvedValue(X({ category: 'mascota', subtype: undefined, summary: 'Perro perdido.' }));
    await say('Perdí a mi perro');
    await run();
    await press('confirm');
    const q = w.calls.slice(1);
    expect(q).toHaveLength(1);
    expect(q[0].buttons).toEqual(['consent_yes', 'consent_no']);

    await press('consent_yes');
    expect(await allReports()).toHaveLength(0);
    const c = w.calls.slice(2);
    expect(c).toHaveLength(1);
    expect(c[0].buttons).toEqual(['contact_yes', 'contact_no']);
    await press('contact_yes');
    const [report] = await allReports();
    expect(report).toMatchObject({ category: 'mascota', contactPublicConsent: true });
  });

  it('un contact_yes viejo en un robo no activa contactPublicConsent', async () => {
    await say('Me robaron la bici en Güemes');
    await run();
    await press('confirm');
    await press('contact_yes');
    await press('consent_yes');
    const [report] = await allReports();
    expect(report.category).toBe('robo');
    expect(report.contactPublicConsent).toBe(false);
  });

  it('un robo de moto reciente con patente encola plate-match y push urgente', async () => {
    ext.mockResolvedValue(
      X({ subtype: 'moto', vehicle: { type: 'moto', plate: 'ab 123 cd' }, summary: 'Robo de moto.' }),
    );
    await publish();
    const [report] = await allReports();
    expect(report).toMatchObject({ plateNormalized: 'AB123CD', urgent: true });
    expect(enqueueJob).toHaveBeenCalledWith(QUEUES.plateMatch, { reportId: report.id });
    expect(enqueueJob).toHaveBeenCalledWith(QUEUES.sendPush, { kind: 'urgent', reportId: report.id });
  });

  it('un avistamiento con patente encola solo plate-match: el push lo manda el cruce (R31)', async () => {
    ext.mockResolvedValue(
      X({ category: 'avistamiento', subtype: undefined, vehicle: { plate: 'AB123CD' }, summary: 'Vieron la moto.' }),
    );
    await publish();
    const [report] = await allReports();
    expect(report).toMatchObject({ category: 'avistamiento', urgent: true });
    expect(enqueueJob).toHaveBeenCalledWith(QUEUES.plateMatch, { reportId: report.id });
    expect(vi.mocked(enqueueJob).mock.calls.filter((c) => c[0] === QUEUES.sendPush)).toEqual([]);
  });

  it('un avistamiento sin patente manda su push urgente al crearse', async () => {
    ext.mockResolvedValue(X({ category: 'avistamiento', subtype: undefined, summary: 'Vieron la moto.' }));
    await publish();
    const [report] = await allReports();
    expect(enqueueJob).toHaveBeenCalledWith(QUEUES.sendPush, { kind: 'urgent', reportId: report.id });
  });
});

describe('atomicidad y reintentos (I-1)', () => {
  it('si falla algo dentro de la transacción del evento no queda reporte y el reintento crea uno solo', async () => {
    await say('Me robaron la bici en Güemes');
    await run();
    await press('confirm');
    await tap('consent_yes');
    // En el evento del consentimiento now() se llama 1 vez al crear el reporte y 1 al marcar processedAt:
    // la 2ª llamada ocurre con el reporte ya insertado y dentro de la transacción.
    let calls = 0;
    nowFn = () => {
      if (++calls === 2) throw new Error('boom dentro de la transacción');
      return new Date();
    };
    await expect(run()).rejects.toThrow('boom');
    expect(await allReports()).toHaveLength(0);
    expect((await getConv()).state).toBe('awaiting_consent');

    nowFn = () => new Date();
    await run();
    expect(await allReports()).toHaveLength(1);
    await run();
    expect(await allReports()).toHaveLength(1);
  });

  it('si falla el envío o el encolado después del commit, el reintento no duplica el reporte', async () => {
    ext.mockResolvedValue(X({ subtype: 'moto', vehicle: { plate: 'AB123CD' } }));
    vi.mocked(enqueueJob).mockRejectedValue(new Error('pg-boss caído'));
    vi.spyOn(w.wa, 'sendText').mockRejectedValue(new Error('Meta caído'));
    vi.spyOn(console, 'error').mockImplementation(() => {});
    await publish();
    expect(await allReports()).toHaveLength(1);
    expect(console.error).toHaveBeenCalledWith(expect.stringContaining('no se pudo encolar'), expect.anything());
    await run();
    expect(await allReports()).toHaveLength(1);
    expect((await getConv()).state).toBe('idle');
  });

  it('si falla el envío de "resuelto", el reintento no resuelve el reporte siguiente', async () => {
    await publish();
    await publish();
    expect(await allReports()).toHaveLength(2);
    ext.mockResolvedValue(X({ intent: 'resolved' }));
    vi.spyOn(w.wa, 'sendText').mockRejectedValue(new Error('Meta caído'));
    vi.spyOn(console, 'error').mockImplementation(() => {});
    await say('apareció mi bici!');
    await run();
    await run();
    expect((await allReports()).filter((r) => r.status === 'resolved')).toHaveLength(1);
  });
});

describe('errores permanentes (I-3)', () => {
  it('una media que da 404 no bloquea: se extrae sin archivo y llega la ficha', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    vi.mocked(w.wa.downloadMedia).mockRejectedValue(new WhatsAppApiError('no existe', 404));
    await inbound('audio', {}, { type: 'audio', audio: { id: 'gone' } });
    ext.mockImplementation(async (input: { messages: { mediaBytes?: Uint8Array }[] }) => {
      expect(input.messages[0].mediaBytes).toBeUndefined();
      return X();
    });
    await run();
    expect(w.calls).toHaveLength(1);
    expect(w.calls[0].buttons).toContain('confirm');
  });

  it('una media con error transitorio (503) se reintenta: relanza y no consume el mensaje', async () => {
    vi.mocked(w.wa.downloadMedia).mockRejectedValue(new WhatsAppApiError('caído', 503));
    await inbound('audio', {}, { type: 'audio', audio: { id: 'x' } });
    await expect(run()).rejects.toThrow('caído');
    expect((await db.select().from(messages))[0].processedAt).toBeNull();
  });

  it('un borrador sin categoría al crear el reporte responde "no entendí" y descarta el borrador', async () => {
    ext.mockResolvedValue(X({ category: undefined }));
    await say('algo pasó');
    await run();
    await press('confirm');
    await press('consent_yes');
    expect(await allReports()).toHaveLength(0);
    expect(w.calls[w.calls.length - 1].text).toContain('No te entendí');
    expect(await getConv()).toMatchObject({ state: 'idle', draft: null, draftStartedAt: null });
    expect((await db.select().from(messages)).filter((m) => m.direction === 'in' && !m.processedAt)).toHaveLength(0);
  });

  it('error inesperado: relanza salvo en el último intento, donde descarta los mensajes y avisa', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    ext.mockRejectedValue(new Error('bug raro'));
    await say('Me robaron la bici');
    await expect(run()).rejects.toThrow('bug raro');
    expect(w.calls).toHaveLength(0);

    await run({ lastAttempt: true });
    expect(w.calls).toHaveLength(1);
    expect(w.calls[0].text).toBe(FALLBACK);
    expect((await db.select().from(messages)).find((m) => m.direction === 'in')?.processedAt).not.toBeNull();
    await run({ lastAttempt: true });
    expect(w.calls).toHaveLength(1);
  });

  it('un TypeError común (bug) no es transitorio: en el último intento descarta y avisa', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    ext.mockRejectedValue(new TypeError("Cannot read properties of undefined (reading 'x')"));
    await say('Me robaron la bici');
    await run({ lastAttempt: true });
    expect(w.calls).toHaveLength(1);
    expect(w.calls[0].text).toBe(FALLBACK);
    expect((await db.select().from(messages)).find((m) => m.direction === 'in')?.processedAt).not.toBeNull();
  });

  it('una falla de red (fetch failed) es transitoria: relanza, y en el último intento descarta y avisa', async () => {
    const log = vi.spyOn(console, 'error').mockImplementation(() => {});
    ext.mockRejectedValue(new TypeError('fetch failed', { cause: { code: 'ECONNRESET' } }));
    await say('Me robaron la bici');
    await expect(run()).rejects.toThrow('fetch failed');
    expect(w.calls).toHaveLength(0);
    await run({ lastAttempt: true });
    expect(w.calls.map((c) => c.text)).toEqual([FALLBACK]);
    expect(log.mock.calls.flat().join(' ')).not.toContain('Me robaron');
  });

  it('un LlmUnavailableError transitorio relanza, y en el último intento descarta y avisa', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    ext.mockRejectedValue(new LlmUnavailableError('caído'));
    await say('Me robaron la bici');
    await expect(run()).rejects.toBeInstanceOf(LlmUnavailableError);
    expect(w.calls).toHaveLength(0);
    await run({ lastAttempt: true });
    expect(w.calls.map((c) => c.text)).toEqual([FALLBACK]);
  });

  it('un error fatal de la IA no se reintenta ni bloquea: descarta, avisa una vez y el siguiente mensaje se procesa', async () => {
    const log = vi.spyOn(console, 'error').mockImplementation(() => {});
    ext.mockRejectedValueOnce(
      new LlmUnavailableError('no recuperable', { fatal: true, cause: new Error('Me robaron la bici (texto crudo)') }),
    );
    await say('Me robaron la bici');
    await expect(run()).resolves.toBeUndefined();
    expect(w.calls.map((c) => c.text)).toEqual([FALLBACK]);
    expect((await db.select().from(messages)).find((m) => m.direction === 'in')?.processedAt).not.toBeNull();
    expect(log.mock.calls.flat().map(String).join(' ')).not.toContain('Me robaron');
    await run();
    expect(w.calls).toHaveLength(1);
    await say('Me robaron la bici en Güemes');
    await run();
    expect(w.calls[1]).toMatchObject({ method: 'sendButtons' });
  });
});

describe('smalltalk, spam y no entendí (R29)', () => {
  const pushedHandoff = () =>
    vi.mocked(enqueueJob).mock.calls.some((c) => c[0] === QUEUES.sendPush && (c[1] as { kind?: string }).kind === 'handoff');

  it('"¡Gracias!" y "👍" después de un reporte: una línea de cierre, después silencio y sin handoff', async () => {
    await publish();
    const before = w.calls.length;
    ext.mockResolvedValue(X({ intent: 'smalltalk', category: undefined }));
    await say('¡Gracias!');
    await run();
    expect(w.calls.slice(before).map((c) => c.text)).toEqual(['¡Gracias a vos! Si pasa algo más, escribime por acá.']);
    await say('👍');
    await run();
    expect(w.calls).toHaveLength(before + 1);
    expect((await getConv()).state).toBe('idle');
    expect(pushedHandoff()).toBe(false);
  });

  it('smalltalk lejos de un reporte muestra el menú cada vez, sin derivar', async () => {
    ext.mockResolvedValue(X({ intent: 'smalltalk', category: undefined }));
    await say('hola');
    await run();
    await say('buenas');
    await run();
    expect(w.calls.map((c) => c.text)).toEqual([expect.stringContaining('1. Reportar'), expect.stringContaining('1. Reportar')]);
    expect((await getConv())).toMatchObject({ state: 'idle', failedAttempts: 0 });
    expect(pushedHandoff()).toBe(false);
  });

  it('spam dos veces: sin respuesta, sin handoff y sin push', async () => {
    ext.mockResolvedValue(X({ intent: 'spam', category: undefined }));
    await say('Vendo zapatillas, escribime');
    await run();
    await say('Oferta imperdible');
    await run();
    expect(w.calls).toHaveLength(0);
    expect((await getConv()).state).toBe('idle');
    expect(vi.mocked(enqueueJob)).not.toHaveBeenCalled();
    expect((await db.select().from(messages)).every((m) => m.processedAt !== null)).toBe(true);
  });

  it('dos mensajes que no se entienden seguidos todavía derivan', async () => {
    ext.mockResolvedValue(X({ intent: 'unclear', category: undefined }));
    await say('asdf qwer');
    await run();
    await say('zxcv');
    await run();
    expect((await getConv()).state).toBe('handoff');
    expect(pushedHandoff()).toBe(true);
  });
});

describe('menú numerado y consulta de patente (R30)', () => {
  async function showMenu() {
    ext.mockResolvedValueOnce(X({ intent: 'smalltalk', category: undefined }));
    await say('hola');
    await run();
    expect(w.calls[w.calls.length - 1].text).toContain('1. Reportar');
  }

  it('"2" después del menú pide la patente sin pasar por la IA, y la patente se contesta', async () => {
    // El robo es de otro vecino: uno propio y reciente abriría la ventana de cierre (R29).
    const [owner] = await db.insert(contacts).values({ channel: 'whatsapp', externalId: 'otro', phone: 'otro' }).returning();
    await db.insert(reports).values({ contactId: owner!.id, category: 'robo', plateNormalized: 'AB123CD', addressText: 'Rivadavia 2345, Centro' });
    await showMenu();
    ext.mockClear();
    await say(' 2) ');
    await run();
    expect(ext).not.toHaveBeenCalled();
    expect(w.calls[w.calls.length - 1].text).toMatch(/^Pasame la patente/);
    expect((await getConv()).state).toBe('awaiting_plate');
    await say('ab 123 cd');
    await run();
    expect(ext).not.toHaveBeenCalled();
    expect(w.calls[w.calls.length - 1].text).toContain('zona Centro');
    expect((await getConv()).state).toBe('idle');
  });

  it('"1" después del menú pide el reporte y "3" deriva', async () => {
    await showMenu();
    ext.mockClear();
    await say('1.');
    await run();
    expect(w.calls[w.calls.length - 1].text).toContain('Contame qué pasó');
    await showMenu();
    ext.mockClear();
    await say('3');
    await run();
    expect(ext).not.toHaveBeenCalled();
    expect((await getConv()).state).toBe('handoff');
  });

  it.each([
    ['"1" con un borrador a medias', 'awaiting_info', '1'],
    ['una fila en idle que quedó con el borrador anterior', 'idle', null],
  ] as const)('%s: el reporte nuevo no arrastra nada del viejo', async (_case, state, reply) => {
    ext.mockResolvedValueOnce(X({ missingFields: ['when'] }));
    await say('Me robaron la bici en Güemes');
    await run();
    await showMenu();
    await db.update(conversations).set({ state }).where(eq(conversations.id, convId));
    if (reply) {
      await say(reply);
      await run();
    }
    ext.mockResolvedValue(X({ category: 'pozo', summary: 'Pozo.', locationText: undefined }));
    await say('Hay un pozo enorme');
    await run();
    expect(ext.mock.lastCall![0].previousDraft).toBeUndefined();
    expect(w.calls.at(-1)!.text).not.toContain('Güemes');
    await press('confirm');
    await press('consent_yes');
    expect((await allReports())[0]).toMatchObject({ originalText: 'Hay un pozo enorme', lat: null, addressText: null });
  });

  it('un "2" sin menú previo va a la IA como siempre', async () => {
    ext.mockResolvedValue(X({ intent: 'unclear', category: undefined }));
    await say('2');
    await run();
    expect(ext).toHaveBeenCalledTimes(1);
  });

  it('una consulta de patente sin patente (o inválida) pide la patente y nunca dice "no hay reportes"', async () => {
    for (const queriedPlate of [undefined, 'AB12CD']) {
      ext.mockResolvedValue(X({ intent: 'plate_query', category: undefined, queriedPlate }));
      await say('quiero consultar una patente');
      await run();
      const last = w.calls[w.calls.length - 1].text;
      expect(last).toMatch(/^Pasame la patente/);
      expect(last).not.toContain('No hay reportes');
    }
  });
});

describe('answerPlateQuery', () => {
  it('devuelve la zona del robo activo con esa patente normalizada', async () => {
    await db.insert(reports).values([
      { contactId, category: 'robo', plateNormalized: 'AB123CD', addressText: 'Güemes', status: 'resolved' },
      { contactId, category: 'avistamiento', plateNormalized: 'AB123CD', addressText: 'Puerto' },
      { contactId, category: 'robo', plateNormalized: 'AB123CD', addressText: 'Centro', occurredAt: new Date(1765360000_000) },
    ]);
    expect(await answerPlateQuery('ab123cd')).toEqual({ zone: 'Centro', occurredAt: new Date(1765360000_000) });
    expect(await answerPlateQuery('ab 123 cd')).toMatchObject({ zone: 'Centro' });
    expect(await answerPlateQuery('zz999zz')).toBeNull();
    expect(await answerPlateQuery('basura')).toBeNull();
  });

  it('no cuenta held ni resolved, y la zona nunca trae la altura (R27)', async () => {
    await db.insert(reports).values([
      { contactId, category: 'robo', plateNormalized: 'AB123CD', addressText: 'Rivadavia 2345, Centro', status: 'held' },
      { contactId, category: 'robo', plateNormalized: 'AB123CD', addressText: 'Rivadavia 2345, Centro', status: 'resolved' },
    ]);
    expect(await answerPlateQuery('AB123CD')).toBeNull();
    await db.insert(reports).values({
      contactId,
      category: 'robo',
      plateNormalized: 'AB123CD',
      addressText: 'Av. Colón 2345, B7600 Mar del Plata, Provincia de Buenos Aires, Argentina',
      status: 'approved',
    });
    const match = await answerPlateQuery('AB123CD');
    expect(match?.zone).toBe('Av. Colón');
    expect(match?.zone).not.toMatch(/\d/);
  });

  it('el plate_query del bot contesta con la zona', async () => {
    await db.insert(reports).values({ contactId, category: 'robo', plateNormalized: 'AB123CD', addressText: 'Centro' });
    ext.mockResolvedValue(X({ intent: 'plate_query', queriedPlate: 'AB123CD' }));
    await say('¿está robada AB123CD?');
    await run();
    expect(w.calls[0].text).toContain('zona Centro');
  });
});
