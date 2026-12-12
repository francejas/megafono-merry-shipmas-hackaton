import { randomUUID } from 'node:crypto';
import { afterAll, afterEach, describe, expect, it } from 'vitest';
import { QUEUES, enqueueConversation, getBoss, stopBoss } from '@/src/jobs/boss';

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

async function waitFor(cond: () => boolean, timeoutMs = 5000) {
  const start = Date.now();
  while (!cond() && Date.now() - start < timeoutMs) await sleep(50);
}

type Run = { at: number; conversationId: string };

// Registra un worker de prueba (polling rápido) que anota las corridas de una conversación.
async function listen(conversationId: string, onRun?: (n: number) => Promise<void>) {
  const boss = await getBoss();
  const runs: Run[] = [];
  let active = 0;
  let maxActive = 0;
  await boss.work<{ conversationId: string }>(
    QUEUES.processConversation,
    { pollingIntervalSeconds: 0.5, localConcurrency: 2 },
    async (jobs) => {
      for (const job of jobs) {
        if (job.data.conversationId !== conversationId) continue;
        active++;
        maxActive = Math.max(maxActive, active);
        runs.push({ at: Date.now(), conversationId });
        try {
          await onRun?.(runs.length);
        } finally {
          active--;
        }
      }
    },
  );
  return { runs, maxActive: () => maxActive };
}

describe('agrupación de mensajes', () => {
  afterEach(async () => {
    const boss = await getBoss();
    await boss.offWork(QUEUES.processConversation);
  });
  afterAll(async () => {
    await stopBoss();
  });

  it('dos mensajes en la ventana generan un solo process-conversation', async () => {
    const id = randomUUID();
    const { runs } = await listen(id);
    await enqueueConversation(id, 1);
    await enqueueConversation(id, 1);
    await waitFor(() => runs.length >= 1);
    await sleep(1800);
    expect(runs).toHaveLength(1);
  });

  it('tres mensajes separados por menos que la ventana generan una sola corrida, tras el último', async () => {
    const id = randomUUID();
    const { runs } = await listen(id);
    const t0 = Date.now();
    await enqueueConversation(id, 1);
    await sleep(600);
    await enqueueConversation(id, 1);
    await sleep(600);
    const lastAt = Date.now();
    await enqueueConversation(id, 1);
    await waitFor(() => runs.length >= 1);
    await sleep(1800);
    expect(runs).toHaveLength(1);
    // El silencio se mide desde el último mensaje, no desde el primero.
    expect(runs[0]!.at - lastAt).toBeGreaterThanOrEqual(900);
    expect(runs[0]!.at - t0).toBeGreaterThanOrEqual(2000);
  });

  it('un botón (espera 0) con un texto pendiente adelanta la corrida: corre una sola vez, ya', async () => {
    const id = randomUUID();
    const { runs } = await listen(id);
    await enqueueConversation(id, 20);
    const t0 = Date.now();
    await enqueueConversation(id, 0);
    await waitFor(() => runs.length >= 1);
    expect(runs).toHaveLength(1);
    expect(runs[0]!.at - t0).toBeLessThan(5000);
    await sleep(1000);
    expect(runs).toHaveLength(1);
  });

  it('un mensaje durante una corrida activa genera una segunda corrida sin solaparse', async () => {
    const id = randomUUID();
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    // localConcurrency 2: sin la política stately, la 2ª corrida arrancaría en paralelo.
    const { runs, maxActive } = await listen(id, async (n) => {
      if (n === 1) await gate;
    });
    try {
      await enqueueConversation(id, 1);
      await waitFor(() => runs.length >= 1);
      expect(runs).toHaveLength(1);
      // Llega un mensaje mientras la primera corrida sigue activa.
      await enqueueConversation(id, 1);
      await sleep(2000); // la ventana vence, pero la corrida 1 sigue bloqueada
      expect(runs).toHaveLength(1);
      release();
      await waitFor(() => runs.length >= 2);
      await sleep(1800);
      expect(runs).toHaveLength(2);
      expect(maxActive()).toBe(1);
    } finally {
      release();
    }
  });
});
