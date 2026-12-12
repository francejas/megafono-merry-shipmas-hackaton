import { defineConfig } from 'drizzle-kit';

// .env se carga con --env-file-if-exists en los scripts db:*. Las migraciones van por la conexión directa si está.
const url = process.env.DATABASE_URL_UNPOOLED || process.env.DATABASE_URL;
if (!url) throw new Error('Falta la variable de entorno DATABASE_URL. Completala en .env');

export default defineConfig({
  dialect: 'postgresql',
  schema: './src/db/schema.ts',
  out: './drizzle',
  dbCredentials: { url },
});
