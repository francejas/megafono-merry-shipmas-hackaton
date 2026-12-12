import { describe, expect, it } from 'vitest';
import type { Report } from '@/src/db/schema';
import { toPublicReport } from '@/src/reports/public';

const base = {
  id: 'id1',
  contactId: 'c1',
  category: 'mascota',
  subtype: null,
  status: 'approved',
  occurredAt: null,
  lat: -38,
  lng: -57.5,
  summary: 'Perro perdido',
  originalText: 'Se perdió mi perro',
  originalConsent: 'with_name',
  contactPublicConsent: true,
  mediaApproved: true,
  approvedAt: new Date('2026-12-10T12:00:00Z'),
} as unknown as Report;

describe('toPublicReport', () => {
  it('no expone contactId ni el nombre del contacto', () => {
    const out = toPublicReport(base, [], '+54911');
    expect(out).not.toHaveProperty('contactId');
    expect(out.contactPhone).toBe('+54911');
    expect(out.originalText).toBe('Se perdió mi perro');
  });

  it('visible: sin original ni media', () => {
    const out = toPublicReport({ ...base, status: 'visible' }, [{ derivedKey: 'a.jpg', excluded: false }]);
    expect(out.originalText).toBeUndefined();
    expect(out.mediaUrls).toEqual([]);
  });

  it('resolved con consentimiento pero nunca aprobado: sin original (R26)', () => {
    const out = toPublicReport({ ...base, status: 'resolved', approvedAt: null, originalConsent: 'without_name' }, []);
    expect(out.originalText).toBeUndefined();
    expect(out.resolved).toBe(true);
  });

  it('un estado no público lanza', () => {
    expect(() => toPublicReport({ ...base, status: 'held' }, [])).toThrow();
  });
});
