import { randomUUID } from 'node:crypto';
import { afterAll, describe, expect, it } from 'vitest';
import { QUEUES, enqueueConversation, getBoss, stopBoss } from '@/src/jobs/boss';

const QUEUE = QUEUES.processConversation;

// Se mira la cola y se toman trabajos a mano: sin worker no hay que esperar a que venza la ventana.
const jobsOf = async (id: string) => (await getBoss()).findJobs(QUEUE, { key: id });

async function claim(id: string) {
  const boss = await getBoss();
  const jobs = await boss.fetch<{ conversationId: string }>(QUEUE, { batchSize: 1000, ignoreStartAfter: true });
  return jobs.filter((j) => j.data.conversationId === id);
}

describe('agrupación de mensajes', () => {
  afterAll(stopBoss);

  it('cada mensaje en la ventana reprograma el mismo trabajo: el silencio se mide desde el último', async () => {
    const id = randomUUID();
    await enqueueConversation(id, 20);
    const [first] = await jobsOf(id);
    await enqueueConversation(id, 20);
    const jobs = await jobsOf(id);
    expect(jobs).toHaveLength(1);
    expect(jobs[0]!.id).toBe(first!.id);
    expect(jobs[0]!.startAfter.getTime()).toBeGreaterThan(first!.startAfter.getTime());
  });

  it('un botón (espera 0) con un texto pendiente adelanta el mismo trabajo a ya', async () => {
    const id = randomUUID();
    await enqueueConversation(id, 20);
    await enqueueConversation(id, 0);
    const jobs = await jobsOf(id);
    expect(jobs).toHaveLength(1);
    expect(jobs[0]!.startAfter.getTime()).toBeLessThan(Date.now() + 5000);
  });

  it('un mensaje durante una corrida activa espera a que termine y corre después', async () => {
    const id = randomUUID();
    await enqueueConversation(id, 0);
    const [running] = await claim(id);
    await enqueueConversation(id, 0);
    expect((await jobsOf(id)).map((j) => j.state).sort()).toEqual(['active', 'created']);
    expect(await claim(id)).toEqual([]);
    await (await getBoss()).complete(QUEUE, running!.id);
    expect(await claim(id)).toHaveLength(1);
  });
});
