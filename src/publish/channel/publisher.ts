export const CHANNEL_GAP_MIN_MS = 15_000;
export const CHANNEL_GAP_MAX_MS = 30_000;

/**
 * Próximo instante en que se puede enviar al Canal: entre 15 y 30 s después del último envío
 * (`rand` en [0, 1) elige el punto de la ventana). Sin envío previo, o con la ventana ya vencida, es `now`.
 */
export function nextChannelSlot(lastSentAt: Date | null, now: Date, rand: () => number): Date {
  if (!lastSentAt) return now;
  const slot = lastSentAt.getTime() + CHANNEL_GAP_MIN_MS + rand() * (CHANNEL_GAP_MAX_MS - CHANNEL_GAP_MIN_MS);
  return slot <= now.getTime() ? now : new Date(slot);
}
