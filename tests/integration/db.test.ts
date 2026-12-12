import { sql } from 'drizzle-orm';
import { expect, it } from 'vitest';
import { db } from '@/src/db/client';

it('conecta a la base de test', async () => {
  const res = await db.execute(sql`select 1 as one`);
  expect(res.rows[0]).toEqual({ one: 1 });
});
