import { describe, expect, it } from 'vitest';
import { nextChannelSlot } from '@/src/publish/channel/publisher';

const NOW = new Date('2026-12-10T12:00:00Z');

describe('nextChannelSlot', () => {
  it('sin envío previo devuelve now', () => {
    expect(nextChannelSlot(null, NOW, () => 0.5)).toEqual(NOW);
  });

  it('con un envío de hace 5 s y rand=0 espera hasta lastSentAt + 15 s', () => {
    const last = new Date(NOW.getTime() - 5_000);
    expect(nextChannelSlot(last, NOW, () => 0)).toEqual(new Date(last.getTime() + 15_000));
  });

  it('con rand cerca de 1 llega a lastSentAt + 30 s', () => {
    const last = new Date(NOW.getTime() - 5_000);
    const slot = nextChannelSlot(last, NOW, () => 0.999999);
    expect(slot.getTime() - last.getTime()).toBeGreaterThan(29_990);
    expect(slot.getTime() - last.getTime()).toBeLessThanOrEqual(30_000);
  });

  it('si ya pasó la ventana devuelve now', () => {
    const last = new Date(NOW.getTime() - 60_000);
    expect(nextChannelSlot(last, NOW, () => 1)).toEqual(NOW);
  });
});
