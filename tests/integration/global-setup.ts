import { drizzle } from 'drizzle-orm/node-postgres';
import { migrate } from 'drizzle-orm/node-postgres/migrator';
import pg from 'pg';
import type { TestProject } from 'vitest/node';

/** setup.ts vacía todas las tablas: nunca correr contra una base que no sea de test. */
export function testDatabaseName(url: string): string {
  const name = decodeURIComponent(new URL(url).pathname.slice(1));
  if (!name.endsWith('_test')) throw new Error(`TEST_DATABASE_URL debe apuntar a una base terminada en _test (es "${name}")`);
  return name;
}

async function withClient(url: string, run: (client: pg.Client) => Promise<unknown>) {
  const client = new pg.Client({ connectionString: url });
  await client.connect();
  try {
    await run(client);
  } finally {
    await client.end();
  }
}

/** Una vez por corrida: crea la base si falta (docker/init-db.sql solo corre con un volumen vacío) y la migra. */
export default async function setup(project: TestProject) {
  // Este proceso no recibe `test.env`: la dirección sale de la configuración, sin importar src/config/env.
  const url = project.config.env.DATABASE_URL!;
  const name = testDatabaseName(url);
  const admin = new URL(url);
  admin.pathname = '/postgres';
  await withClient(admin.toString(), async (client) => {
    const { rowCount } = await client.query('select 1 from pg_database where datname = $1', [name]);
    if (!rowCount) await client.query(`create database "${name.replaceAll('"', '""')}"`);
  });
  await withClient(url, (client) => migrate(drizzle(client), { migrationsFolder: 'drizzle' }));
}
