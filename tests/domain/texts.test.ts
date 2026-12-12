import { describe, expect, it } from 'vitest';
import {
  NO_INTERVENE,
  buildChannelText,
  buildInstagramCaption,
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
  hashtags: ['#MarDelPlata'],
};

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

  it('máximo 30 hashtags, sin duplicados y con #', () => {
    const tags = Array.from({ length: 40 }, (_, i) => `tag${i}`).concat(['#tag0']);
    const c = buildInstagramCaption({ ...base, hashtags: tags }, URL);
    const found = c.match(/#\w+/g) ?? [];
    expect(found).toHaveLength(30);
    expect(new Set(found).size).toBe(30);
  });

  it('queda en 2200 con original largo y 40 hashtags a la vez', () => {
    const tags = Array.from({ length: 40 }, (_, i) => `hashtag_largo_${i}`);
    for (const category of ['robo', 'avistamiento'] as const) {
      const c = buildInstagramCaption(
        { ...base, category, originalText: 'b'.repeat(5000), hashtags: tags },
        URL,
      );
      expect(c.length).toBeLessThanOrEqual(2200);
      expect(c.endsWith(`…\n\nTexto completo en ${URL}`)).toBe(true);
      if (category === 'avistamiento') expect(c).toContain(NO_INTERVENE);
    }
  });
});

describe('buildChannelText', () => {
  it('incluye el link y no incluye original ni hashtags', () => {
    const t = buildChannelText(base, URL);
    expect(t).toContain(URL);
    expect(t).toContain(base.summary);
    expect(t).not.toContain('Mensaje original');
    expect(t).not.toContain('#');
    expect(t).not.toContain(NO_INTERVENE);
  });

  it('agrega NO_INTERVENE al final cuando corresponde', () => {
    const t = buildChannelText({ ...base, category: 'actividad_sospechosa' }, URL);
    expect(t).toContain(URL);
    expect(t.endsWith(NO_INTERVENE)).toBe(true);
  });
});
