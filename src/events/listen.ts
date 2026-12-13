import { EventEmitter } from 'node:events';
import pg from 'pg';
import { directDatabaseUrl } from '@/src/config/env';
import { describeError } from '@/src/errors';
import { EVENTS_CHANNEL, type AdminEvent } from '@/src/events/notify';

export type { AdminEvent } from '@/src/events/notify';

const MAX_BACKOFF_MS = 30_000;

const bus = new EventEmitter();
bus.setMaxListeners(0);

type ListenClient = Pick<pg.Client, 'connect' | 'query' | 'end' | 'on' | 'removeAllListeners'>;

let client: ListenClient | undefined;
let starting: Promise<void> | undefined;
let subscribers = 0;
let closed = false;
let retryTimer: NodeJS.Timeout | undefined;
let attempt = 0;
let baseDelayMs = 500;

const defaultFactory = (): ListenClient =>
  new pg.Client({ connectionString: directDatabaseUrl(), connectionTimeoutMillis: 10_000 });
let createClient: () => ListenClient = defaultFactory;

/** Solo para tests: cliente falso y espera base del backoff. Sin argumentos vuelve a los valores reales. */
export function configureListenerForTests(opts: { createClient?: () => ListenClient; baseDelayMs?: number } = {}): void {
  createClient = opts.createClient ?? defaultFactory;
  baseDelayMs = opts.baseDelayMs ?? 500;
}

/** Listeners registrados en el bus (para tests). */
export function busListenerCount(): number {
  return bus.listenerCount('event');
}

/** Cantidad de suscriptores activos (para tests). */
export function subscriberCount(): number {
  return subscribers;
}

function scheduleReconnect(): void {
  if (closed || subscribers === 0 || retryTimer || client || starting) return;
  const delay = Math.min(MAX_BACKOFF_MS, baseDelayMs * 2 ** attempt++);
  retryTimer = setTimeout(() => {
    retryTimer = undefined;
    start().catch(() => scheduleReconnect());
  }, delay);
  retryTimer.unref();
}

async function connect(): Promise<void> {
  const c = createClient();
  const drop = () => {
    if (client === c) client = undefined;
    c.removeAllListeners();
    c.on('error', () => {});
    c.end().catch(() => {});
    scheduleReconnect();
  };
  c.on('error', (err) => {
    console.error('[events] conexión LISTEN caída', describeError(err));
    drop();
  });
  c.on('end', drop);
  c.on('notification', (msg) => {
    if (msg.channel !== EVENTS_CHANNEL || !msg.payload) return;
    try {
      bus.emit('event', JSON.parse(msg.payload) as AdminEvent);
    } catch {
      // payload ajeno: se ignora
    }
  });
  try {
    await c.connect();
    await c.query(`LISTEN ${EVENTS_CHANNEL}`);
  } catch (err) {
    c.removeAllListeners();
    c.on('error', () => {});
    c.end().catch(() => {});
    throw err;
  }
  client = c;
  attempt = 0;
}

function start(): Promise<void> {
  if (client) return Promise.resolve();
  starting ??= connect().then(
    () => {
      starting = undefined;
    },
    (err) => {
      starting = undefined;
      throw err;
    },
  );
  return starting;
}

/**
 * Se suscribe a los eventos del panel. Un solo cliente `pg` dedicado por proceso hace LISTEN
 * (se crea con el primer suscriptor y se reconecta con backoff si se cae). Devuelve la función para desuscribirse.
 */
export async function subscribeEvents(listener: (event: AdminEvent) => void): Promise<() => void> {
  closed = false;
  bus.on('event', listener);
  subscribers++;
  let done = false;
  const unsubscribe = () => {
    if (done) return;
    done = true;
    bus.off('event', listener);
    subscribers--;
  };
  if (!client) {
    try {
      await start();
    } catch (err) {
      // El primer intento falló: el stream igual queda abierto y se reintenta en segundo plano.
      console.error('[events] no se pudo escuchar', describeError(err));
      scheduleReconnect();
    }
  }
  return unsubscribe;
}

/** Cierra la conexión LISTEN (tests y apagado). */
export async function closeEventListener(): Promise<void> {
  closed = true;
  if (retryTimer) clearTimeout(retryTimer);
  retryTimer = undefined;
  const c = client;
  client = undefined;
  bus.removeAllListeners();
  subscribers = 0;
  if (c) {
    c.removeAllListeners();
    c.on('error', () => {});
    await c.end().catch(() => {});
  }
}
