import { describeError } from '@/src/errors';
import { enqueueJob } from '@/src/jobs/boss';
import type { PendingJob } from '@/src/reports/repo';

/**
 * Encola trabajos cuando sus efectos ya están guardados: pg-boss queda fuera de la transacción (no se adapta el
 * cliente de drizzle a su opción `db`), así que un fallo se loguea y no se relanza. `data` lleva solo ids, por
 * eso se puede loguear.
 */
export async function enqueueAfterCommit(jobs: PendingJob[]): Promise<void> {
  for (const { queue, data } of jobs) {
    try {
      await enqueueJob(queue, data);
    } catch (err) {
      console.error('[jobs] no se pudo encolar', { queue, data, error: describeError(err) });
    }
  }
}
