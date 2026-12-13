import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { eq } from 'drizzle-orm';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { db } from '@/src/db/client';
import { publications, reportMedia } from '@/src/db/schema';
import { resetChannelMemory, runPublishChannel } from '@/src/jobs/handlers/publish-channel';
import type { ChannelSender } from '@/src/publish/channel/socket';
import { getSetting, setSetting } from '@/src/publish/channel/settings';
import { LocalDiskStorage } from '@/src/media/storage';
import { setMediaStorage } from '@/src/media/storage-instance';
import { insertReport } from './helpers';

const JID = '120363000000000000@newsletter';
let dir: string;
beforeAll(async () => {
  dir = await mkdtemp(path.join(tmpdir(), 'alertas-channel-'));
  setMediaStorage(new LocalDiskStorage(dir));
});
afterAll(async () => {
  setMediaStorage(null);
  await rm(dir, { recursive: true, force: true });
});
beforeEach(resetChannelMemory);
afterEach(() => vi.restoreAllMocks());

function fakeSocket(over: Partial<ChannelSender> = {}) {
  const sent: { jid: string; text: string; imageBytes?: Uint8Array }[] = [];
  const socket: ChannelSender = {
    status: 'connected',
    sendToChannel: vi.fn(async (jid, content) => {
      sent.push({ jid, ...content });
      return { id: 'msg-1' };
    }),
    ...over,
  };
  return { socket, sent };
}

async function seedPub(reportId: string, status: 'queued' | 'publishing' = 'queued') {
  const [p] = await db
    .insert(publications)
    .values({ reportId, target: 'channel', format: 'text', status })
    .returning();
  return p!;
}
const pubOf = async (id: string) => (await db.select().from(publications).where(eq(publications.id, id)))[0]!;
const NOSLEEP = { sleep: async () => {}, jid: JID };

describe('runPublishChannel', () => {
  it('publica solo texto, marca published con externalId y guarda channelLastSentAt', async () => {
    const r = await insertReport();
    const p = await seedPub(r.id);
    const { socket, sent } = fakeSocket();
    await runPublishChannel(p.id, { ...NOSLEEP, socket });
    expect(sent).toHaveLength(1);
    expect(sent[0]!.jid).toBe(JID);
    expect(sent[0]!.text).toContain(`/r/${r.id}`);
    expect(sent[0]!.imageBytes).toBeUndefined();
    expect(await pubOf(p.id)).toMatchObject({ status: 'published', externalId: 'msg-1', error: null });
    expect((await pubOf(p.id)).publishedAt).toBeInstanceOf(Date);
    expect(typeof (await getSetting('channelLastSentAt'))).toBe('string');
  });

  it('dos llamadas con el mismo id producen un solo envío', async () => {
    const r = await insertReport();
    const p = await seedPub(r.id);
    const { socket } = fakeSocket();
    await Promise.all([
      runPublishChannel(p.id, { ...NOSLEEP, socket }),
      runPublishChannel(p.id, { ...NOSLEEP, socket }),
    ]);
    expect(socket.sendToChannel).toHaveBeenCalledTimes(1);
  });

  it('sin CHANNEL_JID queda failed', async () => {
    const r = await insertReport();
    const p = await seedPub(r.id);
    const { socket } = fakeSocket();
    await runPublishChannel(p.id, { sleep: async () => {}, socket, jid: undefined });
    expect(await pubOf(p.id)).toMatchObject({ status: 'failed', error: 'Canal no configurado' });
    expect(socket.sendToChannel).not.toHaveBeenCalled();
  });

  it('con el socket desconectado queda failed', async () => {
    const r = await insertReport();
    const p = await seedPub(r.id);
    const { socket } = fakeSocket({ status: 'disconnected' });
    await runPublishChannel(p.id, { ...NOSLEEP, socket });
    expect(await pubOf(p.id)).toMatchObject({ status: 'failed', error: 'Canal desconectado' });
    expect(socket.sendToChannel).not.toHaveBeenCalled();
  });

  it('un job tomado antes de que exista el socket espera a que aparezca y conecte, y envía (A-3)', async () => {
    const r = await insertReport();
    const p = await seedPub(r.id);
    const { socket, sent } = fakeSocket({ status: 'disconnected' });
    let polls = 0;
    const getSocket = vi.fn(() => (polls < 3 ? undefined : socket));
    const sleep = vi.fn(async () => {
      polls++;
      if (polls === 6) socket.status = 'connected';
    });
    await runPublishChannel(p.id, { jid: JID, sleep, getSocket, rand: () => 0 });
    expect(await pubOf(p.id)).toMatchObject({ status: 'published' });
    expect(sent).toHaveLength(1);
    expect(getSocket.mock.calls.length).toBeGreaterThan(3);
  });

  it('si el socket nunca conecta en los 20 s, queda failed "Canal desconectado"', async () => {
    const r = await insertReport();
    const p = await seedPub(r.id);
    const sleep = vi.fn(async () => {});
    await runPublishChannel(p.id, { jid: JID, sleep, getSocket: () => undefined });
    expect(await pubOf(p.id)).toMatchObject({ status: 'failed', error: 'Canal desconectado' });
    expect(sleep).toHaveBeenCalledTimes(40);
  });

  it('un error de envío deja failed con un mensaje fijo y no filtra el secreto al log ni a la base', async () => {
    const r = await insertReport();
    const p = await seedPub(r.id);
    const secret = 'SECRETO-noiseKey-123';
    const spy = vi.spyOn(console, 'error').mockImplementation(() => {});
    const { socket } = fakeSocket({
      sendToChannel: vi.fn(async () => {
        throw new Error(`Failed query: insert into baileys_auth\nparams: ${secret}`);
      }),
    });
    await runPublishChannel(p.id, { ...NOSLEEP, socket });
    const row = await pubOf(p.id);
    expect(row.status).toBe('failed');
    expect(row.error).toBe('No se pudo enviar al Canal. Revisá el Canal antes de reintentar.');
    expect(JSON.stringify(spy.mock.calls)).not.toContain(secret);
  });

  it.each([
    { name: 'falla', fails: true, after: { status: 'queued', error: null }, sends: 2 },
    { name: 'sale', fails: false, after: { status: 'published', externalId: 'lento' }, sends: 1 },
  ])('un envío lento que $name después de que el admin reencoló no pisa la cola ni se duplica', async ({ fails, after, sends }) => {
    const p = await seedPub((await insertReport()).id);
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const { socket } = fakeSocket();
    vi.mocked(socket.sendToChannel).mockImplementationOnce(async () => {
      await db.update(publications).set({ status: 'queued' }).where(eq(publications.id, p.id));
      if (fails) throw new Error('se cortó');
      return { id: 'lento' };
    });
    await runPublishChannel(p.id, { ...NOSLEEP, socket });
    expect(await pubOf(p.id)).toMatchObject(after);
    // El trabajo reencolado.
    await runPublishChannel(p.id, { ...NOSLEEP, socket });
    expect(socket.sendToChannel).toHaveBeenCalledTimes(sends);
    expect((await pubOf(p.id)).status).toBe('published');
  });

  it('si el envío salió y falla la base al guardar, no queda failed y el siguiente respeta el espacio', async () => {
    const r1 = await insertReport();
    const r2 = await insertReport();
    const p1 = await seedPub(r1.id);
    const p2 = await seedPub(r2.id);
    const secret = 'SECRETO-params-456';
    const spy = vi.spyOn(console, 'error').mockImplementation(() => {});
    const { socket } = fakeSocket();
    vi.spyOn(db, 'transaction').mockRejectedValueOnce(new Error(`Failed query: x\nparams: ${secret}`));
    const now = new Date('2026-12-10T12:00:00Z');
    await runPublishChannel(p1.id, { socket, jid: JID, sleep: async () => {}, now: () => now, rand: () => 0 });
    expect((await pubOf(p1.id)).status).toBe('publishing');
    expect(socket.sendToChannel).toHaveBeenCalledTimes(1);
    expect(JSON.stringify(spy.mock.calls)).not.toContain(secret);

    // La base no guardó channelLastSentAt: el espacio sale de la memoria del worker.
    const sleep = vi.fn(async () => {});
    await runPublishChannel(p2.id, { socket, jid: JID, sleep, now: () => new Date(now.getTime() + 5_000), rand: () => 0 });
    expect(sleep).toHaveBeenCalledWith(10_000);
  });

  it('espera su turno según channelLastSentAt', async () => {
    const r = await insertReport();
    const p = await seedPub(r.id);
    const now = new Date('2026-12-10T12:00:00Z');
    await setSetting('channelLastSentAt', new Date(now.getTime() - 5_000).toISOString());
    const sleep = vi.fn(async () => {});
    const { socket } = fakeSocket();
    await runPublishChannel(p.id, { socket, jid: JID, sleep, now: () => now, rand: () => 0 });
    expect(sleep).toHaveBeenCalledWith(10_000);
  });

  async function withImage(reportId: string) {
    const storage = new LocalDiskStorage(dir);
    await storage.put('derived-a.jpg', new Uint8Array([1, 2, 3]), 'image/jpeg');
    await db.insert(reportMedia).values({ reportId, kind: 'image', originalKey: 'orig-a.jpg', derivedKey: 'derived-a.jpg' });
  }

  it('channelSendImages=false manda solo texto aunque haya imagen', async () => {
    const r = await insertReport({ mediaApproved: true });
    await withImage(r.id);
    const p = await seedPub(r.id);
    const { socket, sent } = fakeSocket();
    await runPublishChannel(p.id, { ...NOSLEEP, socket });
    expect(sent[0]!.imageBytes).toBeUndefined();
  });

  it('channelSendImages=true con mediaApproved manda la imagen derivada', async () => {
    await setSetting('channelSendImages', true);
    const r = await insertReport({ mediaApproved: true });
    await withImage(r.id);
    const p = await seedPub(r.id);
    const { socket, sent } = fakeSocket();
    await runPublishChannel(p.id, { ...NOSLEEP, socket });
    expect([...sent[0]!.imageBytes!]).toEqual([1, 2, 3]);
  });

  it('channelSendImages=true con la imagen todavía sin derivar la deriva y la manda (carrera con derive-media)', async () => {
    await setSetting('channelSendImages', true);
    const r = await insertReport({ mediaApproved: true });
    const sharp = (await import('sharp')).default;
    const jpeg = await sharp({ create: { width: 64, height: 48, channels: 3, background: '#336699' } }).jpeg().toBuffer();
    await new LocalDiskStorage(dir).put('orig-race.jpg', new Uint8Array(jpeg), 'image/jpeg');
    await db.insert(reportMedia).values({ reportId: r.id, kind: 'image', originalKey: 'orig-race.jpg' });
    const p = await seedPub(r.id);
    const { socket, sent } = fakeSocket();
    await runPublishChannel(p.id, { ...NOSLEEP, socket });
    expect(sent[0]!.imageBytes?.length).toBeGreaterThan(0);
    const [m] = await db.select().from(reportMedia).where(eq(reportMedia.reportId, r.id));
    expect(m!.derivedKey).not.toBeNull();
  });

  it('si no se puede derivar la imagen, manda solo el texto', async () => {
    await setSetting('channelSendImages', true);
    const r = await insertReport({ mediaApproved: true });
    await db.insert(reportMedia).values({ reportId: r.id, kind: 'image', originalKey: 'no-existe.jpg' });
    const p = await seedPub(r.id);
    const { socket, sent } = fakeSocket();
    vi.spyOn(console, 'error').mockImplementation(() => {});
    await runPublishChannel(p.id, { ...NOSLEEP, socket });
    expect(sent[0]!.imageBytes).toBeUndefined();
    expect((await pubOf(p.id)).status).toBe('published');
  });

  it('channelSendImages=true sin mediaApproved manda solo texto', async () => {
    await setSetting('channelSendImages', true);
    const r = await insertReport({ mediaApproved: false });
    await withImage(r.id);
    const p = await seedPub(r.id);
    const { socket, sent } = fakeSocket();
    await runPublishChannel(p.id, { ...NOSLEEP, socket });
    expect(sent[0]!.imageBytes).toBeUndefined();
  });
});
