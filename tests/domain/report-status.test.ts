import { expect, it } from 'vitest';
import { isReviewed, qualifiesForAutoPublish, resolvePatch, statusOnApprove } from '@/src/domain/report-status';

const now = new Date('2026-12-10T12:00:00Z');

it.each([
  ['visible', null, 'approved'],
  ['held', null, 'approved'],
  ['held', now, 'resolved'],
  ['approved', null, 'approved'],
  ['approved', now, 'resolved'],
  ['resolved', now, 'resolved'],
  ['hidden', null, null],
  ['merged', null, null],
] as const)('aprobar un %s con resolvedAt %s da %s', (status, resolvedAt, expected) => {
  expect(statusOnApprove({ status, resolvedAt })).toBe(expected);
});

it.each([
  ['visible', { status: 'resolved', resolvedAt: now }],
  ['approved', { status: 'resolved', resolvedAt: now }],
  ['held', { resolvedAt: now }],
] as const)('resolver un %s', (status, expected) => {
  expect(resolvePatch(status, now)).toEqual(expected);
});

it.each([
  ['visible', true, false],
  ['held', true, false],
  ['approved', false, true],
  ['resolved', true, true],
  ['resolved', false, false],
] as const)('un %s con mediaApproved %s está revisado: %s', (status, mediaApproved, expected) => {
  expect(isReviewed({ status, mediaApproved })).toBe(expected);
});

type Candidate = Parameters<typeof qualifiesForAutoPublish>[0];
const carTheft: Candidate = {
  category: 'robo',
  subtype: 'auto',
  urgent: true,
  plateNormalized: 'AB123CD',
  sensitiveReasons: [],
  status: 'visible',
};

it.each<[string, Partial<Candidate>, boolean]>([
  ['robo de auto', {}, true],
  ['robo de moto', { subtype: 'moto' }, true],
  ['robo de bici', { subtype: 'bicicleta' }, false],
  ['avistamiento', { category: 'avistamiento' }, false],
  ['robo no urgente', { urgent: false }, false],
  ['robo sin patente', { plateNormalized: null }, false],
  ['robo con motivos sensibles', { sensitiveReasons: ['minors'] }, false],
  ['robo held', { status: 'held' }, false],
])('publicación automática, %s: %j da %s', (_name, change, expected) => {
  expect(qualifiesForAutoPublish({ ...carTheft, ...change })).toBe(expected);
});
