import { expect, it } from 'vitest';
import { canRetryChannel } from '@/src/reports/approve';

const now = new Date('2026-12-10T12:00:00Z');

// El botón del panel aparece para failed y para queued/publishing de más de 10 min (R32).
it.each([
  ['failed', 0, true],
  ['queued', 11, true],
  ['publishing', 11, true],
  ['queued', 5, false],
  ['publishing', 5, false],
  ['published', 60, false],
] as const)('reintentar el Canal: %s de hace %i min da %s', (status, minutes, expected) => {
  expect(canRetryChannel({ status, updatedAt: new Date(now.getTime() - minutes * 60_000) }, now)).toBe(expected);
});

it('sin publicación del Canal no hay qué reintentar', () => {
  expect(canRetryChannel(undefined, now)).toBe(false);
});
