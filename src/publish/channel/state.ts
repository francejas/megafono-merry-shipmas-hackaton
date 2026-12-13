import QRCode from 'qrcode';
import { env } from '@/src/config/env';
import { db } from '@/src/db/client';
import { settings } from '@/src/db/schema';
import { formatWhen } from '@/src/domain/texts';
import type { ChannelSettingKey } from '@/src/publish/channel/settings';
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

const STATUSES: readonly string[] = ['disconnected', 'qr', 'connected'];

/** Estado del Canal tal como lo publica el worker en `settings`. El QR se renderiza acá, en el servidor. */
export async function loadChannelState(): Promise<ChannelState> {
  // Una sola consulta: son pocas claves y así el estado y el QR son del mismo momento.
  const rows = await db.select().from(settings);
  const saved: Partial<Record<ChannelSettingKey, unknown>> = Object.fromEntries(rows.map((r) => [r.key, r.value]));
  const { channelStatus: raw, channelQr: qr, channelLastSentAt: last } = saved;
  const status = (typeof raw === 'string' && STATUSES.includes(raw) ? raw : 'disconnected') as ChannelStatus;
  return {
    status,
    qrDataUrl: status === 'qr' && typeof qr === 'string' ? await QRCode.toDataURL(qr, { margin: 1, width: 320 }) : null,
    lastSentLabel: typeof last === 'string' && !Number.isNaN(Date.parse(last)) ? formatWhen(new Date(last), env.TZ_DISPLAY) : null,
    configured: !!env.CHANNEL_JID,
    autoPublishVehicleTheft: saved.autoPublishVehicleTheft === true,
    channelSendImages: saved.channelSendImages === true,
  };
}
