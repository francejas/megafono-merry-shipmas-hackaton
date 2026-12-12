import QRCode from 'qrcode';
import { env } from '@/src/config/env';
import { getFlag, getSetting, type ChannelSettingKey } from '@/src/publish/channel/settings';
import type { ChannelStatus } from '@/src/publish/channel/socket';

export interface ChannelState {
  status: ChannelStatus;
  /** Data URL del QR de vinculación (secreto: solo para admins), o null. */
  qrDataUrl: string | null;
  /** Último envío ya formateado en `TZ_DISPLAY` (en el servidor, así no hay desfase al hidratar). */
  lastSentLabel: string | null;
  configured: boolean;
  autoPublishVehicleTheft: boolean;
  channelSendImages: boolean;
}

const dateFmt = new Intl.DateTimeFormat('es-AR', {
  timeZone: env.TZ_DISPLAY,
  day: '2-digit',
  month: '2-digit',
  hour: '2-digit',
  minute: '2-digit',
  hourCycle: 'h23',
});

const STATUSES: readonly string[] = ['disconnected', 'qr', 'connected'];

/** Estado del Canal tal como lo publica el worker en `settings`. El QR se renderiza acá, en el servidor. */
export async function loadChannelState(): Promise<ChannelState> {
  const raw = await getSetting('channelStatus' satisfies ChannelSettingKey);
  const status = (typeof raw === 'string' && STATUSES.includes(raw) ? raw : 'disconnected') as ChannelStatus;
  const qr = await getSetting('channelQr');
  const last = await getSetting('channelLastSentAt');
  return {
    status,
    qrDataUrl: status === 'qr' && typeof qr === 'string' ? await QRCode.toDataURL(qr, { margin: 1, width: 320 }) : null,
    lastSentLabel: typeof last === 'string' && !Number.isNaN(Date.parse(last)) ? dateFmt.format(new Date(last)) : null,
    configured: !!env.CHANNEL_JID,
    autoPublishVehicleTheft: await getFlag('autoPublishVehicleTheft'),
    channelSendImages: await getFlag('channelSendImages'),
  };
}
