import { withAdmin } from '@/src/auth/guards';
import { loadChannelState } from '@/src/publish/channel/state';

/** Estado del Canal para el panel. Lleva el QR de vinculación: solo admins, nunca cacheable. */
export const GET = withAdmin(async () =>
  Response.json(await loadChannelState(), { headers: { 'cache-control': 'private, no-store' } }),
);
