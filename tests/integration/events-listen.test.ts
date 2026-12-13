import { EventEmitter } from 'node:events';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  closeEventListener,
  configureListenerForTests,
  subscribeEvents,
  subscriberCount,
  type AdminEvent,
} from '@/src/events/listen';

class FakeClient extends EventEmitter {
  constructor(private readonly behaviour: 'connect-fails' | 'listen-fails' | 'ok') {
    super();
  }
  async connect() {
    if (this.behaviour === 'connect-fails') throw Object.assign(new Error('the database system is starting up'), { code: '57P03' });
  }
  async query() {
    if (this.behaviour === 'listen-fails') throw Object.assign(new Error('listen failed'), { code: '57P03' });
  }
  async end() {
    this.emit('end');
  }
}

beforeEach(() => {
  vi.useFakeTimers();
});
afterEach(async () => {
  vi.useRealTimers();
  await closeEventListener();
  configureListenerForTests();
});

describe('listen: reconexión', () => {
  it('reintenta tras fallos consecutivos y entrega eventos cuando por fin conecta', async () => {
    const plan: FakeClient['behaviour'][] = ['connect-fails', 'listen-fails', 'ok'];
    const clients: FakeClient[] = [];
    configureListenerForTests({
      baseDelayMs: 5,
      createClient: () => {
        const c = new FakeClient(plan[clients.length] ?? 'ok');
        clients.push(c);
        return c as never;
      },
    });
    const received: AdminEvent[] = [];
    await subscribeEvents((e) => received.push(e));
    await vi.advanceTimersByTimeAsync(300);
    expect(clients.length).toBe(3);
    const event: AdminEvent = { type: 'report.updated', reportId: 'r1' };
    clients[2]!.emit('notification', { channel: 'alertas_events', payload: JSON.stringify(event) });
    expect(received).toEqual([event]);
  });

  it('un suscriptor nuevo durante un reintento pendiente no crea un segundo cliente LISTEN', async () => {
    const clients: FakeClient[] = [];
    configureListenerForTests({
      baseDelayMs: 20,
      createClient: () => {
        const c = new FakeClient(clients.length === 0 ? 'connect-fails' : 'ok');
        clients.push(c);
        return c as never;
      },
    });
    const received: AdminEvent[] = [];
    await subscribeEvents((e) => received.push(e));
    await subscribeEvents((e) => received.push(e));
    await vi.advanceTimersByTimeAsync(250);
    expect(clients.length).toBe(2);
    expect(subscriberCount()).toBe(2);
    clients[1]!.emit('notification', { channel: 'alertas_events', payload: JSON.stringify({ type: 'report.created', reportId: 'x' }) });
    expect(received).toHaveLength(2);
  });
});
