import { drizzle } from 'drizzle-orm/node-postgres';
import pg from 'pg';
import { env } from '@/src/config/env';
import { describeError } from '@/src/publish/channel/safe-error';

export const pool = new pg.Pool({ connectionString: env.DATABASE_URL });

// Un error en un cliente inactivo (Postgres reinició, se cortó la red) no debe tirar la web ni el worker: sin
// este listener, el 'error' del pool sin manejar termina el proceso. Se loguea solo el resumen (nombre y código).
pool.on('error', (err) => console.error('[pg pool] error en un cliente inactivo', describeError(err)));

export const db = drizzle(pool);
