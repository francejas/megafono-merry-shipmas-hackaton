import { eq } from 'drizzle-orm';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { WhatsAppClient } from '@/src/channels/whatsapp/client';
import { db } from '@/src/db/client';
import { contacts, conversations, messages, plateMatches, reportMedia, reports } from '@/src/db/schema';
import { handlePlateMatch } from '@/src/jobs/handlers/plate-match';
import type { Extraction } from '@/src/llm/schema';
import { setSetting } from '@/src/publish/channel/settings';
import { loadChannelState } from '@/src/publish/channel/state';
import { loadMatches, loadQueue } from '@/src/reports/queue';
import { runConversation } from '@/src/reports/runner';

vi.mock('@/src/jobs/boss', async (orig) => ({
  ...(await orig<typeof import('@/src/jobs/boss')>()),
  enqueueJob: vi.fn(async () => {}),
}));

// Salida exacta de hoy, para que un refactor no la cambie sin querer.

const MIDNIGHT = new Date('2026-12-10T03:05:00Z'); // 00:05 en Buenos Aires
const at = (minute: number) => new Date(Date.UTC(2026, 11, 10, 12, minute));

const POZO: Extraction = {
  intent: 'report',
  category: 'pozo',
  locationText: 'Güemes 1234',
  summary: 'Pozo en Güemes.',
  neutralDescription: 'Pozo en Güemes.',
  missingFields: [],
  sensitive: false,
  sensitiveReasons: [],
  emergencyNow: false,
  platesInImages: [],
  foreignWatermark: false,
  transcripts: [],
};

let contactId: string;
let convId: string;
let sent: unknown[][];
let wa: WhatsAppClient;

beforeEach(async () => {
  sent = [];
  const rec = async (...args: unknown[]) => `wamid.out${sent.push(args)}`;
  wa = { sendText: rec, sendButtons: rec, sendTemplate: rec } as unknown as WhatsAppClient;
  contactId = await addContact('5492230000094');
  const [conv] = await db.insert(conversations).values({ contactId, channel: 'whatsapp' }).returning();
  convId = conv!.id;
});

async function addContact(phone: string) {
  const [c] = await db.insert(contacts).values({ channel: 'whatsapp', externalId: phone, phone }).returning();
  return c!.id;
}

async function addReport(o: Partial<typeof reports.$inferInsert> = {}) {
  const [r] = await db.insert(reports).values({ contactId, category: 'robo', ...o }).returning();
  return r!;
}

/** Guarda un entrante como el webhook (`raw` es el mensaje de Meta entero) y corre el runner. */
async function receive(kind: 'text' | 'button', raw: object, extraction: Extraction = POZO) {
  const [m] = await db
    .insert(messages)
    .values({ conversationId: convId, direction: 'in', kind, raw, text: kind === 'text' ? 'hola' : null })
    .returning();
  await runConversation(convId, { wa, extract: async () => extraction, geocode: async () => null });
  return m!.id;
}

describe('formato de fechas', () => {
  it.each([
    ['con fecha', MIDNIGHT, 'Cuándo: 10/12, 00:05'],
    ['sin fecha', undefined, undefined],
  ])('ficha %s', async (_case, occurredAt, line) => {
    await receive('text', {}, { ...POZO, occurredAt: occurredAt?.toISOString() });
    const card = String(sent[0]![1]);
    expect(card).toContain('¿Está todo bien?');
    expect(card.split('\n').find((l) => l.startsWith('Cuándo:'))).toBe(line);
  });

  it.each([
    [MIDNIGHT, '10/12, 00:05'],
    [null, 'sin fecha'],
  ])('consulta de patente con occurredAt %s', async (occurredAt, when) => {
    await addReport({ plateNormalized: 'AB123CD', addressText: 'Centro', occurredAt });
    await receive('text', {}, { ...POZO, intent: 'plate_query', category: undefined, queriedPlate: 'AB123CD' });
    expect(sent[0]![1]).toBe(`Hay un reporte activo para esa patente: zona Centro, ${when}.`);
  });

  // El aviso de texto libre (también sin coma) ya está en plate-match.test.ts.
  it('la plantilla de vehículo visto va sin coma', async () => {
    await addReport({ plateNormalized: 'AB123CD' });
    const sighting = await addReport({
      contactId: await addContact('5492230000093'),
      category: 'avistamiento',
      plateNormalized: 'AB123CD',
      addressText: 'Puerto',
      occurredAt: MIDNIGHT,
    });
    await handlePlateMatch(sighting.id, { wa });
    expect(sent).toEqual([['5492230000094', 'vehiculo_visto', ['Puerto', '10/12 00:05']]]);
  });

  it('el último envío al Canal va con coma', async () => {
    await setSetting('channelLastSentAt', MIDNIGHT.toISOString());
    expect((await loadChannelState()).lastSentLabel).toBe('10/12, 00:05');
  });
});

// button_reply ya está cubierto en runner.test.ts.
describe('botones que acepta el runner', () => {
  it.each([
    ['list_reply', { type: 'interactive', interactive: { type: 'list_reply', list_reply: { id: 'confirm' } } }, 'awaiting_consent'],
    ['plantilla con payload', { type: 'button', button: { payload: 'confirm', text: 'Sí' } }, 'awaiting_consent'],
    // Sin payload no hay id: el runner lo ignora y marca el mensaje como procesado.
    ['plantilla solo con texto', { type: 'button', button: { text: 'confirm' } }, 'awaiting_confirmation'],
  ])('%s', async (_case, raw, state) => {
    await receive('text', {});
    const id = await receive('button', raw);
    const [conv] = await db.select().from(conversations).where(eq(conversations.id, convId));
    const [msg] = await db.select().from(messages).where(eq(messages.id, id));
    expect(conv!.state).toBe(state);
    expect(msg!.processedAt).not.toBeNull();
  });
});

describe('cola del panel', () => {
  it('qué reportes entran en cada pestaña y en qué orden', async () => {
    await db.insert(reports).values(
      (
        [
          ['visible', 'visible', false, 1, null],
          ['held urgente', 'held', true, 2, null],
          ['aprobado último', 'approved', true, 3, 20],
          ['aprobado primero', 'approved', false, 4, 10],
          ['resuelto', 'resolved', false, 5, null],
          ['resuelto urgente', 'resolved', true, 6, null],
          ['oculto', 'hidden', true, 7, null],
          ['unificado', 'merged', true, 8, null],
        ] as const
      ).map(([summary, status, urgent, created, approved]) => ({
        contactId,
        category: 'robo' as const,
        summary,
        status,
        urgent,
        createdAt: at(created),
        approvedAt: approved === null ? null : at(approved),
      })),
    );
    const summaries = async (tab: Parameters<typeof loadQueue>[0]) => (await loadQueue(tab)).items.map((i) => i.summary);
    expect(await summaries('pendientes')).toEqual(['held urgente', 'visible']);
    expect(await summaries('urgentes')).toEqual(['aprobado último', 'held urgente']);
    expect(await summaries('publicados')).toEqual(['aprobado último', 'aprobado primero', 'resuelto urgente', 'resuelto']);
  });

  it('muestra 50 y avisa si hay más; mediaCount no cuenta los excluidos', async () => {
    const rows = (n: number, status: 'visible' | 'approved') =>
      Array.from({ length: n }, (_, i) => ({ contactId, category: 'robo' as const, status, urgent: status === 'visible', createdAt: at(i) }));
    const inserted = await db.insert(reports).values([...rows(51, 'visible'), ...rows(50, 'approved')]).returning();
    const newest = inserted[50]!.id;
    await db.insert(reportMedia).values([
      { reportId: newest, kind: 'image', originalKey: 'a' },
      { reportId: newest, kind: 'image', originalKey: 'b', excluded: true },
    ]);
    for (const [tab, more] of [['pendientes', true], ['urgentes', true], ['publicados', false]] as const) {
      const queue = await loadQueue(tab);
      expect(queue.items).toHaveLength(50);
      expect(queue.more).toBe(more);
      if (more) expect(queue.items[0]).toMatchObject({ id: newest, mediaCount: 1 });
    }
  });

  it('coincidencias: forma de cada fila, la más nueva primero', async () => {
    const theft = await addReport({ plateNormalized: 'AB123CD', summary: 'Robo', addressText: 'Centro' });
    const seen = await addReport({ category: 'avistamiento', summary: 'Visto', addressText: 'Puerto' });
    const dumped = await addReport({ category: 'vehiculo_descartado' });
    const [old, recent] = await db
      .insert(plateMatches)
      .values([
        { theftReportId: theft.id, sightingReportId: seen.id, kind: 'exact', notifiedAt: at(3), createdAt: at(1) },
        { theftReportId: theft.id, sightingReportId: dumped.id, kind: 'possible', createdAt: at(2) },
      ])
      .returning();
    const common = { plate: 'AB123CD', theft: { id: theft.id, summary: 'Robo', addressText: 'Centro' } };
    expect(await loadMatches()).toEqual({
      more: false,
      items: [
        {
          ...common,
          id: recent!.id,
          kind: 'possible',
          notified: false,
          createdAt: at(2),
          sighting: { id: dumped.id, summary: null, addressText: null, category: 'vehiculo_descartado' },
        },
        {
          ...common,
          id: old!.id,
          kind: 'exact',
          notified: true,
          createdAt: at(1),
          sighting: { id: seen.id, summary: 'Visto', addressText: 'Puerto', category: 'avistamiento' },
        },
      ],
    });
  });
});
