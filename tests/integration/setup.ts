import { afterAll, beforeEach } from 'vitest';
import { env } from '@/src/config/env';
import { pool } from '@/src/db/client';
import { testDatabaseName } from './global-setup';

testDatabaseName(env.DATABASE_URL);

beforeEach(async () => {
  const { rows } = await pool.query<{ tablename: string }>(
    `select tablename from pg_tables where schemaname = 'public'`,
  );
  const list = rows.map((r) => `"public"."${r.tablename}"`).join(', ');
  await pool.query(`truncate table ${list} restart identity cascade`);
});

afterAll(async () => {
  await pool.end();
});
