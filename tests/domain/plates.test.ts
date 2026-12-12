import { describe, expect, it } from 'vitest';
import { normalizePlate, plateDistance } from '@/src/domain/plates';

describe('normalizePlate', () => {
  it('normaliza formato Mercosur', () => {
    for (const raw of ['ab 123 cd', 'AB-123-CD', 'ab123cd']) expect(normalizePlate(raw)).toBe('AB123CD');
  });
  it('acepta formatos viejos', () => {
    expect(normalizePlate('abc123')).toBe('ABC123');
    expect(normalizePlate('123abc')).toBe('123ABC');
    expect(normalizePlate('a123bcd')).toBe('A123BCD');
  });
  it('devuelve null si no es patente', () => {
    expect(normalizePlate('hola')).toBeNull();
  });
});

describe('plateDistance', () => {
  it('cuenta posiciones distintas', () => {
    expect(plateDistance('AB123CD', 'AB128CD')).toBe(1);
    expect(plateDistance('AB123CD', 'AB123CD')).toBe(0);
  });
  it('Infinity si el largo difiere', () => {
    expect(plateDistance('ABC123', 'AB123CD')).toBe(Infinity);
  });
});
