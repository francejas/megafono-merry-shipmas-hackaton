import { eq, sql } from 'drizzle-orm';
import { afterAll, expect, it, vi } from 'vitest';
import { db } from '@/src/db/client';
import { reports } from '@/src/db/schema';
import { closeEventListener, subscribeEvents } from '@/src/events/listen';
import { approveInTx } from '@/src/reports/approve';
import { resolveLatestActiveReport } from '@/src/reports/repo';
import { insertReport } from './helpers';

afterAll(closeEventListener);

const resolve = (contactId: string) => db.transaction((tx) => resolveLatestActiveReport(contactId, new Date(), tx));

it('si el vecino resuelve un held mientras un admin lo aprueba, queda resolved', async () => {
  const report = await insertReport({ status: 'held' });
  let resolving: Promise<boolean> | undefined;
  await db.transaction(async (tx) => {
    await approveInTx(tx, report.id, 'admin-1');
    resolving = resolve(report.contactId);
    // La aprobación no se confirma hasta que el "resuelto" del vecino esté esperando el bloqueo de la fila.
    await vi.waitFor(async () => {
      const { rows } = await db.execute(
        sql`select 1 from pg_stat_activity where datname = current_database() and wait_event_type = 'Lock'`,
      );
      expect(rows).toHaveLength(1);
    });
  });
  expect(await resolving).toBe(true);
  const [after] = await db.select().from(reports).where(eq(reports.id, report.id));
  expect(after).toMatchObject({ status: 'resolved', resolvedAt: expect.any(Date), approvedBy: 'admin-1' });
});

it('resolver avisa al panel', async () => {
  const received = vi.fn();
  const unsubscribe = await subscribeEvents(received);
  const report = await insertReport();
  await resolve(report.contactId);
  await vi.waitFor(() => expect(received).toHaveBeenCalledWith({ type: 'report.updated', reportId: report.id }));
  unsubscribe();
});
