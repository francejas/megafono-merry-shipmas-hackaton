import { DisconnectReason, makeWASocket, type WASocket } from 'baileys';
import { pino } from 'pino';
import { db } from '@/src/db/client';
import { notifyEvent } from '@/src/events/notify';
import { clearPostgresAuthState, loadPostgresAuthState } from '@/src/publish/channel/auth-state';
import { describeError } from '@/src/errors';
import { setSetting } from '@/src/publish/channel/settings';

export type ChannelStatus = 'disconnected' | 'qr' | 'connected';

export interface ChannelContent {
  text: string;
  /** Con imagen, el texto viaja como epígrafe. */
  imageBytes?: Uint8Array;
}

/** Lo que el handler necesita del socket (se inyecta un falso en los tests). */
export interface ChannelSender {
  status: ChannelStatus;
  sendToChannel(jid: string, content: ChannelContent): Promise<{ id?: string }>;
}

const MAX_BACKOFF_MS = 60_000;

/*
 * Socket de Baileys (librería NO oficial) vinculado como dispositivo del chip del Canal. Corre SOLO en el
 * worker. Publica su estado en `settings` (`channelStatus`, `channelQr`) y avisa a la web con `channel.updated`.
 * El QR vincula la cuenta de WhatsApp: es secreto y nunca se loguea. Tampoco credenciales ni claves.
 */
export class ChannelSocket implements ChannelSender {
  status: ChannelStatus = 'disconnected';

  private sock?: WASocket;
  private attempt = 0;
  private timer?: NodeJS.Timeout;
  private stopped = false;
  /** Estado y QR son dos escrituras: van en fila para que las de eventos seguidos no se mezclen. */
  private saving: Promise<void> = Promise.resolve();

  async start(): Promise<void> {
    this.stopped = false;
    await this.publishState('disconnected');
    await this.connect();
  }

  async stop(): Promise<void> {
    this.stopped = true;
    clearTimeout(this.timer);
    // Se suelta primero: el `close` que dispara end() llega con `this.sock !== sock` y se ignora (no escribe en la base).
    const sock = this.sock;
    this.sock = undefined;
    sock?.end(undefined);
    await this.publishState('disconnected');
  }

  async sendToChannel(jid: string, content: ChannelContent): Promise<{ id?: string }> {
    if (!this.sock || this.status !== 'connected') throw new Error('Canal desconectado');
    const msg = content.imageBytes
      ? await this.sock.sendMessage(jid, { image: Buffer.from(content.imageBytes), caption: content.text })
      : await this.sock.sendMessage(jid, { text: content.text });
    return { id: msg?.key?.id ?? undefined };
  }

  private publishState(status: ChannelStatus, qr?: string): Promise<void> {
    this.status = status;
    this.saving = this.saving.then(async () => {
      try {
        await setSetting('channelStatus', status);
        await setSetting('channelQr', qr ?? null);
        await notifyEvent(db, { type: 'channel.updated' });
      } catch (err) {
        console.error('[channel] no se pudo publicar el estado', describeError(err));
      }
    });
    return this.saving;
  }

  private async connect(): Promise<void> {
    if (this.stopped) return;
    try {
      const { state, saveCreds } = await loadPostgresAuthState();
      // stop() pudo llegar durante la carga, cuando todavía no había un socket para cerrar.
      if (this.stopped) return;
      const sock = makeWASocket({ auth: state, logger: pino({ level: 'silent' }), browser: ['Megáfono', 'Chrome', '1.0.0'] });
      this.sock = sock;
      sock.ev.on('creds.update', () => {
        saveCreds().catch((err) => console.error('[channel] no se pudieron guardar las credenciales', describeError(err)));
      });
      sock.ev.on('connection.update', (u) => {
        if (this.sock !== sock) return;
        void this.onUpdate(u);
      });
    } catch (err) {
      console.error('[channel] no se pudo iniciar el socket', describeError(err));
      await this.publishState('disconnected');
      this.scheduleReconnect();
    }
  }

  private async onUpdate(u: { connection?: string; qr?: string; lastDisconnect?: { error?: unknown } }): Promise<void> {
    if (u.qr) await this.publishState('qr', u.qr);
    if (u.connection === 'open') {
      this.attempt = 0;
      await this.publishState('connected');
    } else if (u.connection === 'close') {
      const code = (u.lastDisconnect?.error as { output?: { statusCode?: number } } | undefined)?.output?.statusCode;
      this.sock = undefined;
      await this.publishState('disconnected');
      if (code === DisconnectReason.loggedOut) {
        // WhatsApp cerró la sesión: se borran las credenciales para generar un QR nuevo al reconectar. Con
        // backoff (y contando el intento) aun si el borrado falla, así no hay un bucle apretado.
        try {
          await clearPostgresAuthState();
        } catch (err) {
          console.error('[channel] no se pudo borrar la sesión', describeError(err));
        }
      }
      this.scheduleReconnect();
    }
  }

  private scheduleReconnect(): void {
    if (this.stopped) return;
    const delay = Math.min(MAX_BACKOFF_MS, 1000 * 2 ** this.attempt++);
    clearTimeout(this.timer);
    this.timer = setTimeout(() => void this.connect(), delay);
    this.timer.unref();
  }
}

let current: ChannelSocket | undefined;
/** Socket del proceso worker; en la web es `undefined`. */
export function getChannelSocket(): ChannelSocket | undefined {
  return current;
}
export function startChannelSocket(): ChannelSocket {
  current ??= new ChannelSocket();
  void current.start();
  return current;
}
