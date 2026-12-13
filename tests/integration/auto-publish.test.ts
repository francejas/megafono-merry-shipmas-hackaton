import { eq } from 'drizzle-orm';
import { describe, expect, it } from 'vitest';
import { db } from '@/src/db/client';
import { conversations, publications } from '@/src/db/schema';
import type { ConvDraft } from '@/src/domain/conversation';
import { QUEUES } from '@/src/jobs/boss';
import { setSetting } from '@/src/publish/channel/settings';
import { insertReportFromDraft } from '@/src/reports/repo';
import { insertContact } from './helpers';

describe('publicación automática (insertReportFromDraft)', () => {
  async function run(extraction: Record<string, unknown>) {
    const c = await insertContact();
    const [conv] = await db.insert(conversations).values({ contactId: c.id, channel: 'whatsapp' }).returning();
    const draft: ConvDraft = {
      geocode: null,
      askedMissing: false,
      extraction: {
        intent: 'report',
        missingFields: [],
        platesInImages: [],
        foreignWatermark: false,
        transcripts: [],
        category: 'robo',
        subtype: 'auto',
        summary: 'Robaron un auto',
        neutralDescription: 'Robo de auto',
        vehicle: { plate: 'AB123CD' },
        emergencyNow: true,
        sensitive: false,
        sensitiveReasons: [],
        ...extraction,
      } as ConvDraft['extraction'],
    };
    const out = await db.transaction((tx) =>
      insertReportFromDraft(tx, conv!.id, draft, { original: 'no', contactPublic: false }),
    );
    return out;
  }
  const hasChannelJob = (jobs: { queue: string }[]) => jobs.some((j) => j.queue === QUEUES.publishChannel);
  const chanPubs = (id: string) => db.select().from(publications).where(eq(publications.reportId, id));

  it('con el interruptor prendido, robo de auto urgente con patente encola el Canal sin aprobar', async () => {
    await setSetting('autoPublishVehicleTheft', true);
    const { report, jobs } = await run({});
    const pubs = await chanPubs(report.id);
    expect(pubs).toHaveLength(1);
    expect(pubs[0]).toMatchObject({ target: 'channel', format: 'text', status: 'queued', publishedBy: 'auto' });
    expect(jobs).toContainEqual({ queue: QUEUES.publishChannel, data: { publicationId: pubs[0]!.id } });
    expect(report.status).toBe('visible');
  });

  it('con sensitive no lo encola', async () => {
    await setSetting('autoPublishVehicleTheft', true);
    const { report, jobs } = await run({ sensitive: true, sensitiveReasons: ['minors'] });
    expect(await chanPubs(report.id)).toHaveLength(0);
    expect(hasChannelJob(jobs)).toBe(false);
  });

  it('con el interruptor apagado no lo encola', async () => {
    const { report, jobs } = await run({});
    expect(await chanPubs(report.id)).toHaveLength(0);
    expect(hasChannelJob(jobs)).toBe(false);
  });

  it('una bici no lo encola', async () => {
    await setSetting('autoPublishVehicleTheft', true);
    const { report, jobs } = await run({ subtype: 'bicicleta' });
    expect(await chanPubs(report.id)).toHaveLength(0);
    expect(hasChannelJob(jobs)).toBe(false);
  });

  it('algo que no es robo no lo encola', async () => {
    await setSetting('autoPublishVehicleTheft', true);
    const { report, jobs } = await run({ category: 'pozo', subtype: undefined });
    expect(await chanPubs(report.id)).toHaveLength(0);
    expect(hasChannelJob(jobs)).toBe(false);
  });

  it('sin patente no lo encola', async () => {
    await setSetting('autoPublishVehicleTheft', true);
    const { report, jobs } = await run({ vehicle: undefined });
    expect(await chanPubs(report.id)).toHaveLength(0);
    expect(hasChannelJob(jobs)).toBe(false);
  });

  it('un robo no urgente no lo encola', async () => {
    await setSetting('autoPublishVehicleTheft', true);
    const { report, jobs } = await run({ emergencyNow: false });
    expect(await chanPubs(report.id)).toHaveLength(0);
    expect(hasChannelJob(jobs)).toBe(false);
  });
});
