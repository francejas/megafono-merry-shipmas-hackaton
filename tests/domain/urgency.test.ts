import { describe, expect, it } from 'vitest';
import { isUrgent } from '@/src/domain/urgency';

const now = new Date('2026-12-10T12:00:00Z');
const hoursAgo = (h: number) => new Date(now.getTime() - h * 3_600_000);
const base = { emergency: false, hasPlateMatch: false };

describe('isUrgent', () => {
  it('robo de moto reciente', () => {
    expect(isUrgent({ ...base, category: 'robo', subtype: 'moto', occurredAt: hoursAgo(5) }, now)).toBe(true);
  });
  it('robo de moto viejo', () => {
    expect(isUrgent({ ...base, category: 'robo', subtype: 'moto', occurredAt: hoursAgo(7) }, now)).toBe(false);
  });
  it('robo de auto sin fecha no es urgente', () => {
    expect(isUrgent({ ...base, category: 'robo', subtype: 'auto' }, now)).toBe(false);
  });
  it('robo de bici reciente no es urgente', () => {
    expect(isUrgent({ ...base, category: 'robo', subtype: 'bicicleta', occurredAt: hoursAgo(1) }, now)).toBe(false);
  });
  it('avistamiento', () => {
    expect(isUrgent({ ...base, category: 'avistamiento' }, now)).toBe(true);
  });
  it('emergencia', () => {
    expect(isUrgent({ ...base, category: 'basura', emergency: true }, now)).toBe(true);
  });
  it('match de patente', () => {
    expect(isUrgent({ ...base, category: 'patente', hasPlateMatch: true }, now)).toBe(true);
  });
  it('basura sin match', () => {
    expect(isUrgent({ ...base, category: 'basura' }, now)).toBe(false);
  });
});
