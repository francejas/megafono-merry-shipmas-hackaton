import { existsSync } from 'node:fs';
import { migrate } from 'drizzle-orm/node-postgres/migrator';
import pg from 'pg';
import { afterAll, beforeAll, beforeEach } from 'vitest';
import { env } from '@/src/config/env';
import { db, pool } from '@/src/db/client';

// Crea la base de test si falta (docker/init-db.sql solo corre con un volumen vacío).
async function ensureDatabase(url: string) {
  const name = decodeURIComponent(new URL(url).pathname.slice(1));
  const admin = new URL(url);
  admin.pathname = '/postgres';
  const client = new pg.Client({ connectionString: admin.toString() });
  await client.connect();
  try {
    const { rowCount } = await client.query('select 1 from pg_database where datname = $1', [name]);
    if (!rowCount) await client.query(`create database "${name.replaceAll('"', '""')}"`);
  } finally {
    await client.end();
  }
}

// DATABASE_URL apunta a la base de test (ver vitest.int.config.ts).
beforeAll(async () => {
  await ensureDatabase(env.DATABASE_URL);
  if (existsSync('drizzle')) await migrate(db, { migrationsFolder: 'drizzle' });
});

beforeEach(async () => {
  const { rows } = await pool.query<{ tablename: string }>(
    `select tablename from pg_tables where schemaname = 'public'`,
  );
  if (rows.length === 0) return;
  const list = rows.map((r) => `"public"."${r.tablename}"`).join(', ');
  await pool.query(`truncate table ${list} restart identity cascade`);
});

afterAll(async () => {
  await pool.end();
});
