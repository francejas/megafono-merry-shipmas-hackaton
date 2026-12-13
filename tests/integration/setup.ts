import { existsSync } from 'node:fs';
import { migrate } from 'drizzle-orm/node-postgres/migrator';
import pg from 'pg';
import { afterAll, beforeAll, beforeEach } from 'vitest';
import { env } from '@/src/config/env';
import { db, pool } from '@/src/db/client';

// beforeEach vacía todas las tablas: nunca correr contra una base que no sea de test.
const dbName = decodeURIComponent(new URL(env.DATABASE_URL).pathname.slice(1));
if (!dbName.endsWith('_test')) {
  throw new Error(`TEST_DATABASE_URL debe apuntar a una base terminada en _test (es "${dbName}")`);
}

// Crea la base de test si falta (docker/init-db.sql solo corre con un volumen vacío).
async function ensureDatabase() {
  const admin = new URL(env.DATABASE_URL);
  admin.pathname = '/postgres';
  const client = new pg.Client({ connectionString: admin.toString() });
  await client.connect();
  try {
    const { rowCount } = await client.query('select 1 from pg_database where datname = $1', [dbName]);
    if (!rowCount) await client.query(`create database "${dbName.replaceAll('"', '""')}"`);
  } finally {
    await client.end();
  }
}

// DATABASE_URL apunta a la base de test (ver vitest.int.config.ts).
beforeAll(async () => {
  await ensureDatabase();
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
