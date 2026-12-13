import { eq } from 'drizzle-orm';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { WhatsAppClient } from '@/src/channels/whatsapp/client';
import { db } from '@/src/db/client';
import { conversations, messages, plateMatches, pushSubscriptions, reports, user } from '@/src/db/schema';

vi.mock('@/src/jobs/boss', async (orig) => ({
  ...(await orig<typeof import('@/src/jobs/boss')>()),
  enqueueJob: vi.fn(async () => {}),
}));
import { QUEUES, enqueueJob } from '@/src/jobs/boss';
import { handlePlateMatch } from '@/src/jobs/handlers/plate-match';
import { handleSendPush } from '@/src/jobs/handlers/send-push';
import { sendPushToAdmins } from '@/src/push/push';
import { insertContact, insertReport } from './helpers';

const HOUR = 3600_000;

function fakeWa(opts: { fail?: boolean; wamid?: string } = {}) {
  const calls: { method: string; to: string; args: unknown[] }[] = [];
  let n = 0;
  const rec =
    (method: string) =>
    async (to: string, ...args: unknown[]) => {
      if (opts.fail) throw new Error('boom');
      calls.push({ method, to, args });
      return opts.wamid ?? `wamid.pm${++n}`;
    };
  const wa = { sendText: rec('sendText'), sendTemplate: rec('sendTemplate') } as unknown as WhatsAppClient;
  return { wa, calls };
}

const seedContact = (phone: string) => insertContact({ externalId: phone, phone });

async function seedConv(contactId: string, lastInboundAgoH: number) {
  const [cv] = await db
    .insert(conversations)
    .values({ contactId, channel: 'whatsapp', lastInboundAt: new Date(Date.now() - lastInboundAgoH * HOUR) })
    .returning();
  return cv!;
}

const seedReport = (contactId: string, o: Partial<typeof reports.$inferInsert> = {}) =>
  insertReport({ contactId, subtype: 'auto', plateNormalized: 'AB123CD', ...o });

async function urgentOf(id: string) {
  const [r] = await db.select().from(reports).where(eq(reports.id, id));
  return r!.urgent;
}

const SUB = { p256dh: 'p', auth: 'a' };

beforeEach(() => vi.mocked(enqueueJob).mockClear());

describe('handlePlateMatch', () => {
  it('exact: crea match, marca urgentes, encola push y avisa con texto libre (2 h)', async () => {
    const owner = await seedContact('5492230000092');
    const witness = await seedContact('5492230000093');
    await seedConv(owner.id, 2);
    const theft = await seedReport(owner.id, { plateNormalized: 'AB123CD' });
    const sighting = await seedReport(witness.id, {
      category: 'avistamiento',
      subtype: null,
      plateNormalized: 'AB123CD',
      addressText: 'Güemes 1234',
      occurredAt: new Date('2026-12-10T15:05:00Z'),
    });
    const { wa, calls } = fakeWa();
    await handlePlateMatch(sighting.id, { wa });

    const rows = await db.select().from(plateMatches);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ kind: 'exact', theftReportId: theft.id, sightingReportId: sighting.id });
    expect(rows[0]!.notifiedAt).not.toBeNull();
    expect(await urgentOf(theft.id)).toBe(true);
    expect(await urgentOf(sighting.id)).toBe(true);
    expect(vi.mocked(enqueueJob).mock.calls).toEqual([
      [QUEUES.sendPush, { kind: 'plate_match', theftReportId: theft.id, sightingReportId: sighting.id }],
    ]);
    expect(calls).toHaveLength(1);
    expect(calls[0]!.method).toBe('sendText');
    expect(calls[0]!.to).toBe('5492230000092');
    expect(calls[0]!.args[0]).toContain('Güemes 1234, 10/12 12:05');
    expect(calls[0]!.args[0]).toContain('No intervengas. Llamá al 911.');
    const out = await db.select().from(messages).where(eq(messages.direction, 'out'));
    expect(out).toHaveLength(1);
    expect(out[0]!.externalId).toBe('wamid.pm1');
    expect(out[0]!.processedAt).not.toBeNull();
  });

  it('una conversación sin mensajes entrantes no tapa la que está dentro de la ventana', async () => {
    const owner = await seedContact('5492230000092');
    await seedConv(owner.id, 2);
    await db.insert(conversations).values({ contactId: owner.id, channel: 'whatsapp' });
    await seedReport(owner.id);
    const sighting = await seedReport((await seedContact('5492230000093')).id, { category: 'avistamiento' });
    const { wa, calls } = fakeWa();
    await handlePlateMatch(sighting.id, { wa });
    expect(calls.map((c) => c.method)).toEqual(['sendText']);
  });

  it('si WhatsApp no devuelve el id, el mensaje se guarda con externalId null', async () => {
    const owner = await seedContact('5492230000092');
    await seedConv(owner.id, 2);
    await seedReport(owner.id);
    const sighting = await seedReport((await seedContact('5492230000093')).id, { category: 'avistamiento' });
    await handlePlateMatch(sighting.id, { wa: fakeWa({ wamid: '' }).wa });
    expect(await db.select().from(messages)).toMatchObject([{ direction: 'out', externalId: null }]);
  });

  it('exact con vecino fuera de la ventana de 24 h (30 h): usa la plantilla', async () => {
    const owner = await seedContact('5492230000092');
    const witness = await seedContact('5492230000093');
    await seedConv(owner.id, 30);
    await seedReport(owner.id);
    const sighting = await seedReport(witness.id, { category: 'vehiculo_descartado', subtype: null });
    const { wa, calls } = fakeWa();
    await handlePlateMatch(sighting.id, { wa });
    expect(calls).toHaveLength(1);
    expect(calls[0]!.method).toBe('sendTemplate');
    expect(calls[0]!.args[0]).toBe('vehiculo_visto');
    expect((calls[0]!.args[1] as string[])[0]).toBe('Mar del Plata');
  });

  it('dueño sin número (solo BSUID): le avisa a su BSUID', async () => {
    const owner = await insertContact({ externalId: 'AR.1349120865530274191', phone: null });
    const witness = await seedContact('5492230000093');
    await seedConv(owner.id, 30);
    await seedReport(owner.id);
    const sighting = await seedReport(witness.id, { category: 'vehiculo_descartado', subtype: null });
    const { wa, calls } = fakeWa();
    await handlePlateMatch(sighting.id, { wa });
    expect(calls).toHaveLength(1);
    expect(calls[0]).toMatchObject({ method: 'sendTemplate', to: 'AR.1349120865530274191' });
  });

  it('possible (AB128CD): solo crea el match, sin push ni aviso ni urgente', async () => {
    const owner = await seedContact('5492230000092');
    const witness = await seedContact('5492230000093');
    await seedConv(owner.id, 2);
    const theft = await seedReport(owner.id);
    const sighting = await seedReport(witness.id, { category: 'avistamiento', plateNormalized: 'AB128CD' });
    const { wa, calls } = fakeWa();
    await handlePlateMatch(sighting.id, { wa });
    const rows = await db.select().from(plateMatches);
    expect(rows).toHaveLength(1);
    expect(rows[0]!.kind).toBe('possible');
    expect(rows[0]!.notifiedAt).toBeNull();
    expect(calls).toHaveLength(0);
    expect(enqueueJob).not.toHaveBeenCalled();
    expect(await urgentOf(theft.id)).toBe(false);
  });

  it('un avistamiento urgente sin coincidencia exacta manda su push normal, uno solo (R31)', async () => {
    const owner = await seedContact('5492230000092');
    const witness = await seedContact('5492230000093');
    await seedReport(owner.id, { plateNormalized: 'AB128CD' });
    const sighting = await seedReport(witness.id, { category: 'avistamiento', subtype: null, urgent: true });
    await handlePlateMatch(sighting.id, { wa: fakeWa().wa });
    expect(vi.mocked(enqueueJob).mock.calls).toEqual([[QUEUES.sendPush, { kind: 'urgent', reportId: sighting.id }]]);
  });

  it('sin ningún robo con esa patente también manda el push normal del avistamiento', async () => {
    const witness = await seedContact('5492230000093');
    const sighting = await seedReport(witness.id, { category: 'avistamiento', subtype: null, urgent: true });
    await handlePlateMatch(sighting.id, { wa: fakeWa().wa });
    expect(vi.mocked(enqueueJob).mock.calls).toEqual([[QUEUES.sendPush, { kind: 'urgent', reportId: sighting.id }]]);
  });

  it('dos robos con la misma patente: un solo push de coincidencia', async () => {
    const a = await seedContact('5492230000092');
    const b = await seedContact('5492230000095');
    const witness = await seedContact('5492230000093');
    await seedReport(a.id);
    await seedReport(b.id);
    const sighting = await seedReport(witness.id, { category: 'avistamiento', subtype: null, urgent: true });
    await handlePlateMatch(sighting.id, { wa: fakeWa().wa });
    const pushes = vi.mocked(enqueueJob).mock.calls.filter((c) => c[0] === QUEUES.sendPush);
    expect(pushes).toHaveLength(1);
    expect(pushes[0]![1]).toMatchObject({ kind: 'plate_match', sightingReportId: sighting.id });
  });

  it('un robo resuelto no genera match', async () => {
    const owner = await seedContact('5492230000092');
    const witness = await seedContact('5492230000093');
    await seedReport(owner.id, { resolvedAt: new Date() });
    await seedReport(owner.id, { status: 'hidden' });
    const sighting = await seedReport(witness.id, { category: 'avistamiento' });
    const { wa, calls } = fakeWa();
    await handlePlateMatch(sighting.id, { wa });
    expect(await db.select().from(plateMatches)).toHaveLength(0);
    expect(calls).toHaveLength(0);
  });

  it('reintento idempotente: no avisa dos veces ni duplica filas', async () => {
    const owner = await seedContact('5492230000092');
    const witness = await seedContact('5492230000093');
    await seedConv(owner.id, 2);
    await seedReport(owner.id);
    const sighting = await seedReport(witness.id, { category: 'avistamiento' });
    const { wa, calls } = fakeWa();
    await handlePlateMatch(sighting.id, { wa });
    await handlePlateMatch(sighting.id, { wa });
    expect(calls).toHaveLength(1);
    expect(await db.select().from(plateMatches)).toHaveLength(1);
    expect(enqueueJob).toHaveBeenCalledTimes(1);
  });

  it('robo y avistamiento del mismo contacto: sin match', async () => {
    const owner = await seedContact('5492230000092');
    await seedReport(owner.id);
    const sighting = await seedReport(owner.id, { category: 'avistamiento' });
    const { wa, calls } = fakeWa();
    await handlePlateMatch(sighting.id, { wa });
    expect(await db.select().from(plateMatches)).toHaveLength(0);
    expect(calls).toHaveLength(0);
  });

  it('un reporte nuevo de robo no busca', async () => {
    const a = await seedContact('5492230000092');
    const b = await seedContact('5492230000093');
    await seedReport(a.id);
    const dup = await seedReport(b.id);
    const { wa } = fakeWa();
    await handlePlateMatch(dup.id, { wa });
    expect(await db.select().from(plateMatches)).toHaveLength(0);
  });

  it('si falla el envío: no lanza, deja notifiedAt en null y registra el reportId', async () => {
    const owner = await seedContact('5492230000092');
    const witness = await seedContact('5492230000093');
    await seedConv(owner.id, 2);
    const theft = await seedReport(owner.id);
    const sighting = await seedReport(witness.id, { category: 'avistamiento' });
    const err = vi.spyOn(console, 'error').mockImplementation(() => {});
    const { wa } = fakeWa({ fail: true });
    await expect(handlePlateMatch(sighting.id, { wa })).resolves.toBeUndefined();
    expect(err).toHaveBeenCalledWith(expect.any(String), expect.objectContaining({ reportId: theft.id }));
    err.mockRestore();
    const [row] = await db.select().from(plateMatches);
    expect(row!.notifiedAt).toBeNull();
    expect(await urgentOf(theft.id)).toBe(true);
  });
});

// push_subscriptions.user_id referencia a user.id.
const seedUsers = (...ids: string[]) =>
  db.insert(user).values(ids.map((id) => ({ id, name: id, email: `${id}@example.com` })));

describe('sendPushToAdmins', () => {
  const payload = { title: 't', body: 'b', url: '/admin', urgent: false };

  it('borra la suscripción que responde 410 y conserva las demás', async () => {
    await seedUsers('a', 'b', 'c');
    await db.insert(pushSubscriptions).values([
      { userId: 'a', endpoint: 'https://push/ok', keys: SUB },
      { userId: 'b', endpoint: 'https://push/gone', keys: SUB },
      { userId: 'c', endpoint: 'https://push/flaky', keys: SUB },
    ]);
    const err = vi.spyOn(console, 'error').mockImplementation(() => {});
    const sender = vi.fn(async (sub: { endpoint: string }) => {
      if (sub.endpoint.endsWith('gone')) throw Object.assign(new Error('gone'), { statusCode: 410 });
      if (sub.endpoint.endsWith('flaky')) throw Object.assign(new Error('x'), { statusCode: 500 });
    });
    await sendPushToAdmins(payload, { sender });
    err.mockRestore();
    expect(sender).toHaveBeenCalledTimes(3);
    const left = (await db.select().from(pushSubscriptions)).map((s) => s.endpoint).sort();
    expect(left).toEqual(['https://push/flaky', 'https://push/ok']);
  });
});

describe('handleSendPush', () => {
  it('urgent: título con categoría, resumen truncado y sin datos personales', async () => {
    const c = await seedContact('5492230000092');
    const r = await seedReport(c.id, { summary: 'x'.repeat(300) });
    await seedUsers('a');
    await db.insert(pushSubscriptions).values({ userId: 'a', endpoint: 'https://push/ok', keys: SUB });
    const sender = vi.fn(async (_sub: unknown, _payload: string) => {});
    await handleSendPush({ kind: 'urgent', reportId: r.id }, { sender });
    const body = JSON.parse(sender.mock.calls[0]![1]);
    expect(body).toMatchObject({ title: 'URGENTE: Robo (auto)', url: `/admin/reports/${r.id}`, urgent: true, reportId: r.id });
    expect(body.body.length).toBeLessThanOrEqual(120);
    expect(JSON.stringify(body)).not.toContain('5492230000092');
  });

  it('plate_match: el push lleva al avistamiento, y su Aprobar aprueba el avistamiento (R31)', async () => {
    const owner = await seedContact('5492230000092');
    const witness = await seedContact('5492230000093');
    const theft = await seedReport(owner.id);
    const sighting = await seedReport(witness.id, { category: 'avistamiento', subtype: null, addressText: 'Güemes 1234' });
    await seedUsers('a');
    await db.insert(pushSubscriptions).values({ userId: 'a', endpoint: 'https://push/ok', keys: SUB });
    const sender = vi.fn(async (_sub: unknown, _payload: string) => {});
    await handleSendPush({ kind: 'plate_match', theftReportId: theft.id, sightingReportId: sighting.id }, { sender });
    const body = JSON.parse(sender.mock.calls[0]![1]);
    expect(body).toMatchObject({
      title: 'URGENTE: Coincidencia de patente AB123CD',
      url: `/admin/reports/${sighting.id}`,
      urgent: true,
      reportId: sighting.id,
    });
    expect(body.body).toContain('Güemes 1234');
  });

  it('handoff: aviso no urgente al panel', async () => {
    await seedUsers('a');
    await db.insert(pushSubscriptions).values({ userId: 'a', endpoint: 'https://push/ok', keys: SUB });
    const sender = vi.fn(async (_sub: unknown, _payload: string) => {});
    await handleSendPush({ kind: 'handoff', conversationId: 'c1' }, { sender });
    expect(JSON.parse(sender.mock.calls[0]![1])).toEqual({
      title: 'Un vecino quiere hablar con un admin',
      body: 'Abrí el panel para responder',
      url: '/admin',
      urgent: false,
    });
  });
});
