import { eq } from 'drizzle-orm';
import { expect, it } from 'vitest';
import { db } from '@/src/db/client';
import { contacts, conversations, reports } from '@/src/db/schema';

it('inserta un contacto, una conversación y un reporte, y los lee', async () => {
  const [contact] = await db
    .insert(contacts)
    .values({ channel: 'whatsapp', externalId: '5492230000091', phone: '+5492230000091' })
    .returning();
  expect(contact.blocked).toBe(false);

  const [conv] = await db.insert(conversations).values({ contactId: contact.id, channel: 'whatsapp' }).returning();
  expect(conv.state).toBe('idle');
  expect(conv.correctionCount).toBe(0);
  expect(conv.failedAttempts).toBe(0);

  const [report] = await db
    .insert(reports)
    .values({ contactId: contact.id, category: 'robo', lat: -38.0055, lng: -57.5426 })
    .returning();

  const [read] = await db.select().from(reports).where(eq(reports.id, report.id));
  expect(read.status).toBe('visible');
  expect(read.sensitive).toBe(false);
  expect(read.emergency).toBe(false);
  expect(read.urgent).toBe(false);
  expect(read.mediaApproved).toBe(false);
  expect(read.contactPublicConsent).toBe(false);
  expect(read.sensitiveReasons).toEqual([]);
  expect(read.lat).toBeCloseTo(-38.0055);
  expect(read.createdAt).toBeInstanceOf(Date);
});
