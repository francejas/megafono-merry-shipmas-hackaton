import { betterAuth } from 'better-auth';
import { drizzleAdapter } from 'better-auth/adapters/drizzle';
import { nextCookies } from 'better-auth/next-js';
import { env } from '@/src/config/env';
import { db } from '@/src/db/client';
import * as schema from '@/src/db/schema';

// Valor de desarrollo: solo para development, test y `next build`. Con NODE_ENV=production en runtime
// el secreto es obligatorio (lo exige env.ts) y esta constante nunca se usa.
const DEV_SECRET = 'alertas-mdp-secreto-solo-para-desarrollo-no-usar-en-produccion';
// Misma constante que usa env.ts para detectar `next build`.
const isBuild = process.env.NEXT_PHASE === 'phase-production-build';

let warned = false;
function resolveSecret(): string {
  if (env.BETTER_AUTH_SECRET) return env.BETTER_AUTH_SECRET;
  if (env.NODE_ENV === 'production' && !isBuild) {
    throw new Error('Falta la variable de entorno BETTER_AUTH_SECRET. Completala en .env');
  }
  if (!warned && !isBuild) {
    warned = true;
    console.warn('[auth] falta BETTER_AUTH_SECRET: se usa un secreto de desarrollo');
  }
  return DEV_SECRET;
}

export const auth = betterAuth({
  baseURL: env.PUBLIC_BASE_URL,
  secret: resolveSecret(),
  database: drizzleAdapter(db, { provider: 'pg', schema }),
  // Sin registro público: los admins se crean con `npm run admin:create`.
  emailAndPassword: { enabled: true, disableSignUp: true, minPasswordLength: 10 },
  // Límite de intentos de login. better-auth lo apaga por defecto fuera de producción: se activa siempre.
  rateLimit: {
    enabled: true,
    storage: 'database',
    customRules: { '/sign-in/email': { window: 60, max: 5 } },
  },
  plugins: [nextCookies()],
});
