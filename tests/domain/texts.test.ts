import { describe, expect, it } from 'vitest';
import {
  NO_INTERVENE,
  buildChannelText,
  buildInstagramCaption,
  formatWhen,
  type CaptionInput,
} from '@/src/domain/texts';

const URL = 'https://alertasmdp.example/r/abc';
const base: CaptionInput = {
  category: 'robo',
  subtype: 'moto',
  summary: 'Robaron una moto Honda en la esquina.',
  zone: 'Güemes',
  originalConsent: 'with_name',
  originalText: 'me robaron la moto!! ayuda',
};

it('formatWhen usa coma y la zona horaria pedida (por defecto, Buenos Aires)', () => {
  const d = new Date('2026-12-10T03:05:00Z');
  expect(formatWhen(d)).toBe('10/12, 00:05');
  expect(formatWhen(d, 'UTC')).toBe('10/12, 03:05');
});

describe('buildInstagramCaption', () => {
  it('incluye el original textual entre comillas', () => {
    const c = buildInstagramCaption(base, URL);
    expect(c).toContain('Mensaje original:\n"me robaron la moto!! ayuda"');
    expect(c).not.toContain('Robos MDP');
  });

  it('corta el original largo y termina con el link', () => {
    const c = buildInstagramCaption({ ...base, originalText: 'a'.repeat(3000) }, URL);
    expect(c.length).toBeLessThanOrEqual(2200);
    expect(c.endsWith(`…\n\nTexto completo en ${URL}`)).toBe(true);
    expect(c).toContain(base.summary);
  });

  it('no incluye el original con consentimiento no o null', () => {
    for (const originalConsent of ['no', null] as const) {
      const c = buildInstagramCaption({ ...base, originalConsent }, URL);
      expect(c).not.toContain('Mensaje original');
      expect(c).not.toContain('me robaron la moto');
    }
  });

  it('un avistamiento termina con NO_INTERVENE', () => {
    const c = buildInstagramCaption({ ...base, category: 'avistamiento', subtype: undefined }, URL);
    expect(c.endsWith(NO_INTERVENE)).toBe(true);
  });

  it('con truncado, NO_INTERVENE va justo antes del cierre', () => {
    const c = buildInstagramCaption(
      { ...base, category: 'avistamiento', originalText: 'a'.repeat(3000) },
      URL,
    );
    expect(c.endsWith(`${NO_INTERVENE}\n…\n\nTexto completo en ${URL}`)).toBe(true);
    expect(c.length).toBeLessThanOrEqual(2200);
  });
});

describe('buildChannelText', () => {
  it('incluye el link y no incluye el original', () => {
    const t = buildChannelText(base, URL);
    expect(t).toContain(URL);
    expect(t).toContain(base.summary);
    expect(t).not.toContain('Mensaje original');
    expect(t).not.toContain(NO_INTERVENE);
  });

  it('agrega NO_INTERVENE al final cuando corresponde', () => {
    const t = buildChannelText({ ...base, category: 'actividad_sospechosa' }, URL);
    expect(t).toContain(URL);
    expect(t.endsWith(NO_INTERVENE)).toBe(true);
  });
});
