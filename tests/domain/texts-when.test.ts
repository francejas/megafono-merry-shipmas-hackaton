import { describe, expect, it } from 'vitest';
import { buildChannelText, buildInstagramCaption, type CaptionInput } from '@/src/domain/texts';

const base: CaptionInput = { category: 'pozo', summary: 'Pozo.', zone: 'Güemes', originalConsent: null, hashtags: [] };

describe.each([
  ['buildChannelText', buildChannelText],
  ['buildInstagramCaption', buildInstagramCaption],
])('fecha en %s (hora de Buenos Aires, con coma)', (_name, build) => {
  it.each([
    ['mediodía', new Date('2026-12-10T15:05:00Z'), 'Güemes · 10/12, 12:05'],
    ['recién pasada la medianoche', new Date('2026-12-10T03:05:00Z'), 'Güemes · 10/12, 00:05'],
    ['un texto pasa sin cambios', 'ayer 22:30', 'Güemes · ayer 22:30'],
    ['sin fecha queda solo la zona', undefined, 'Güemes'],
  ])('%s', (_case, occurredAt, line) => {
    expect(build({ ...base, occurredAt }, 'https://x.example/r/1').split('\n')[1]).toBe(line);
  });
});
