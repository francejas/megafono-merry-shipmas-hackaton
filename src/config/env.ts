import { z } from 'zod';

// Claves de servicios externos: obligatorias solo con NODE_ENV=production.
// En development/test son opcionales; usar requireEnv() donde se necesiten.
// Quedan afuera, también en producción: Instagram (IG_USER_ID, IG_ACCESS_TOKEN), que no se usa por ahora, y
// CHANNEL_JID, porque sin él la publicación al grupo de avisos queda apagada (el panel lo avisa en Ajustes).
const EXTERNAL_KEYS = [
  'META_APP_SECRET',
  'WA_VERIFY_TOKEN',
  'WA_PHONE_NUMBER_ID',
  'WA_ACCESS_TOKEN',
  'GEMINI_API_KEY',
  'GOOGLE_MAPS_KEY',
  'VAPID_PUBLIC_KEY',
  'VAPID_PRIVATE_KEY',
  'VAPID_SUBJECT',
  'BETTER_AUTH_SECRET',
] as const;

// Las variables vacías (`KEY=`) cuentan como ausentes.
const optionalString = z.string().min(1).optional();

// `next build` corre con NODE_ENV=production e importa módulos de rutas al juntar los datos de
// página, pero las claves externas solo hacen falta en runtime. Next fija NEXT_PHASE con este
// valor durante el build (PHASE_PRODUCTION_BUILD en next/dist/shared/lib/constants).
const NEXT_BUILD_PHASE = 'phase-production-build';

const baseSchema = z.object({
  NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
  DATABASE_URL: z.string().min(1),
  // Conexión directa a Postgres, sin pooler (la integración de Neon en Vercel la carga con este nombre). La usan
  // pg-boss y LISTEN, que no andan a través de un pooler en modo transacción. Sin ella, se usa DATABASE_URL.
  DATABASE_URL_UNPOOLED: optionalString,
  PUBLIC_BASE_URL: optionalString,
  MEDIA_PUBLIC_BASE_URL: optionalString,
  META_APP_SECRET: optionalString,
  WA_VERIFY_TOKEN: optionalString,
  WA_PHONE_NUMBER_ID: optionalString,
  WA_ACCESS_TOKEN: optionalString,
  // Versión de la Graph API. v27.0 es la más nueva listada en
  // https://developers.facebook.com/docs/graph-api/changelog al implementar. Se puede fijar otra desde .env.
  WA_GRAPH_VERSION: z.string().regex(/^v\d+\.\d+$/).default('v27.0'),
  // Versión de la Graph API de Instagram (Instagram API with Instagram Login, host graph.instagram.com).
  // v27.0 es la que usan los ejemplos de https://developers.facebook.com/docs/instagram-platform/content-publishing
  IG_GRAPH_VERSION: z.string().regex(/^v\d+\.\d+$/).default('v27.0'),
  IG_USER_ID: optionalString,
  IG_ACCESS_TOKEN: optionalString,
  GEMINI_API_KEY: optionalString,
  LLM_MODEL: z.string().min(1).default('gemini-3.5-flash-lite'),
  GOOGLE_MAPS_KEY: optionalString,
  NOMINATIM_USER_AGENT: z.string().min(1).default('megafono-mdp/1.0'),
  VAPID_PUBLIC_KEY: optionalString,
  VAPID_PRIVATE_KEY: optionalString,
  VAPID_SUBJECT: optionalString,
  BETTER_AUTH_SECRET: optionalString,
  MEDIA_DIR: z.string().min(1).default('./media'),
  // Vercel Blob (store privado). Con cualquiera de las dos, la media va a Blob en lugar de MEDIA_DIR (ver
  // src/media/storage-instance.ts). En Vercel, conectar el store al proyecto carga una de las dos sola; el worker
  // en la PC usa el token de lectura y escritura del store.
  BLOB_READ_WRITE_TOKEN: optionalString,
  BLOB_STORE_ID: optionalString,
  DEBOUNCE_SECONDS: z.coerce.number().int().positive().default(20),
  TZ_DISPLAY: z.string().min(1).default('America/Argentina/Buenos_Aires'),
  CHANNEL_JID: optionalString,
  // Número público del bot, solo dígitos con código de país (ej. 5492231234567), para el botón "Reportar por
  // WhatsApp" de la web (wa.me). Sin él, la web no muestra ese botón.
  PUBLIC_WHATSAPP_NUMBER: z.string().regex(/^\d{8,15}$/).optional(),
  // Cuenta de prueba para el jurado, que la web muestra a la vista en la home y en el login. OJO: es un admin
  // completo y queda pública. Sacar las dos variables (y borrar la cuenta) apenas termine la evaluación.
  // trim: cargadas con `... | vercel env add` desde PowerShell pueden traer el salto de línea final.
  DEMO_ADMIN_EMAIL: z.string().trim().min(1).optional(),
  DEMO_ADMIN_PASSWORD: z.string().trim().min(1).optional(),
});

function buildSchema(skipProductionChecks: boolean) {
  return baseSchema
    .superRefine((v, ctx) => {
      if (v.NODE_ENV !== 'production' || skipProductionChecks) return;
      for (const key of ['PUBLIC_BASE_URL', ...EXTERNAL_KEYS] as const) {
        if (!v[key]) ctx.addIssue({ code: 'custom', path: [key], message: 'requerida' });
      }
    })
    .transform((v) => {
      // Solo development/test caen al default local; en production es obligatoria (ver superRefine).
      const PUBLIC_BASE_URL = v.PUBLIC_BASE_URL ?? 'http://localhost:3000';
      return { ...v, PUBLIC_BASE_URL, MEDIA_PUBLIC_BASE_URL: v.MEDIA_PUBLIC_BASE_URL ?? PUBLIC_BASE_URL };
    });
}

export type Env = z.output<ReturnType<typeof buildSchema>>;

export function parseEnv(raw: Record<string, string | undefined>): Env {
  // Trata cadenas vacías como ausentes para que los defaults apliquen.
  const cleaned = Object.fromEntries(Object.entries(raw).filter(([, v]) => v !== undefined && v !== ''));
  const result = buildSchema(raw.NEXT_PHASE === NEXT_BUILD_PHASE).safeParse(cleaned);
  if (!result.success) {
    const detail = result.error.issues.map((i) => `${i.path.join('.') || '(env)'}: ${i.message}`).join('; ');
    throw new Error(`Configuración de entorno inválida: ${detail}`);
  }
  return result.data;
}

export const env: Env = parseEnv(process.env);

/** Conexión directa para pg-boss y LISTEN: DATABASE_URL_UNPOOLED si está, si no DATABASE_URL. */
export function directDatabaseUrl(source: Pick<Env, 'DATABASE_URL' | 'DATABASE_URL_UNPOOLED'> = env): string {
  return source.DATABASE_URL_UNPOOLED ?? source.DATABASE_URL;
}

const isLocal = (url: string) => ['localhost', '127.0.0.1', '[::1]'].includes(URL.parse(url)?.hostname ?? '');

/** Los links que reciben los vecinos se arman con PUBLIC_BASE_URL: con una base remota no puede ser local. */
export function checkPublicBaseUrl(source: Pick<Env, 'PUBLIC_BASE_URL' | 'DATABASE_URL'> = env): void {
  if (isLocal(source.PUBLIC_BASE_URL) && !isLocal(source.DATABASE_URL)) {
    throw new Error('PUBLIC_BASE_URL es local pero la base de datos no: poné la dirección pública de la web');
  }
}

/** Devuelve el valor de una variable opcional o falla con un mensaje claro. */
export function requireEnv(key: keyof Env, source: Env = env): string {
  const value = source[key];
  if (value === undefined || value === '') {
    throw new Error(`Falta la variable de entorno ${key}. Completala en .env`);
  }
  return String(value);
}
