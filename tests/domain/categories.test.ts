import { describe, expect, it } from 'vitest';
import { CATEGORIES, asksContactConsent, goesToChannel, matchesPlates, needsNoIntervene } from '@/src/domain/categories';

describe('categories', () => {
  it('CATEGORIES lista las 11', () => expect(CATEGORIES).toHaveLength(11));
  it('goesToChannel', () => {
    expect(goesToChannel('basura')).toBe(false);
    expect(goesToChannel('robo')).toBe(false);
    expect(goesToChannel('robo', 'bicicleta')).toBe(false);
    expect(goesToChannel('robo', 'moto')).toBe(true);
    expect(goesToChannel('robo', 'auto')).toBe(true);
    for (const c of ['avistamiento', 'vehiculo_descartado', 'actividad_sospechosa', 'mascota'] as const)
      expect(goesToChannel(c)).toBe(true);
  });
  it('needsNoIntervene', () => {
    expect(needsNoIntervene('avistamiento')).toBe(true);
    expect(needsNoIntervene('robo')).toBe(false);
  });
  it('asksContactConsent', () => {
    expect(asksContactConsent('patente')).toBe(true);
    expect(asksContactConsent('pozo')).toBe(false);
  });
  it('matchesPlates', () => {
    expect(matchesPlates('vehiculo_abandonado')).toBe(true);
    expect(matchesPlates('basura')).toBe(false);
  });
});
