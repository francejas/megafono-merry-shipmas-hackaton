import { describe, expect, it } from 'vitest';
import { checkPublicBaseUrl, directDatabaseUrl, parseEnv, requireEnv } from '@/src/config/env';

const minimalValidEnv = {
  NODE_ENV: 'test',
  DATABASE_URL: 'postgres://alertas:alertas@localhost:5432/alertas_test',
};

describe('parseEnv', () => {
  it('falla si falta DATABASE_URL', () => {
    expect(() => parseEnv({})).toThrow(/DATABASE_URL/);
  });

  it('aplica defaults', () => {
    const e = parseEnv(minimalValidEnv);
    expect(e.LLM_MODEL).toBe('gemini-3.5-flash-lite');
    expect(e.DEBOUNCE_SECONDS).toBe(20);
    expect(e.TZ_DISPLAY).toBe('America/Argentina/Buenos_Aires');
  });

  it('MEDIA_PUBLIC_BASE_URL cae en PUBLIC_BASE_URL', () => {
    const e = parseEnv({ ...minimalValidEnv, PUBLIC_BASE_URL: 'https://x.test' });
    expect(e.MEDIA_PUBLIC_BASE_URL).toBe('https://x.test');
    const f = parseEnv({ ...minimalValidEnv, PUBLIC_BASE_URL: 'https://x.test', MEDIA_PUBLIC_BASE_URL: 'https://m.test' });
    expect(f.MEDIA_PUBLIC_BASE_URL).toBe('https://m.test');
  });

  it('exige claves de servicios externos fuera de test', () => {
    expect(() => parseEnv({ NODE_ENV: 'production', DATABASE_URL: minimalValidEnv.DATABASE_URL })).toThrow(/GEMINI_API_KEY/);
  });

  it('convierte DEBOUNCE_SECONDS a número', () => {
    expect(parseEnv({ ...minimalValidEnv, DEBOUNCE_SECONDS: '5' }).DEBOUNCE_SECONDS).toBe(5);
  });

  const prodKeys = [
    'META_APP_SECRET', 'WA_VERIFY_TOKEN', 'WA_PHONE_NUMBER_ID', 'WA_ACCESS_TOKEN', 'GEMINI_API_KEY',
    'GOOGLE_MAPS_KEY', 'VAPID_PUBLIC_KEY', 'VAPID_PRIVATE_KEY', 'VAPID_SUBJECT', 'BETTER_AUTH_SECRET',
  ];
  const prod = { NODE_ENV: 'production', DATABASE_URL: minimalValidEnv.DATABASE_URL, ...Object.fromEntries(prodKeys.map((k) => [k, 'x'])) };

  it('en production exige PUBLIC_BASE_URL', () => {
    expect(() => parseEnv(prod)).toThrow(/PUBLIC_BASE_URL/);
    expect(parseEnv({ ...prod, PUBLIC_BASE_URL: 'https://x.test' }).PUBLIC_BASE_URL).toBe('https://x.test');
  });

  it('en production arranca sin Instagram ni CHANNEL_JID', () => {
    const e = parseEnv({ ...prod, PUBLIC_BASE_URL: 'https://x.test' });
    expect(e.IG_USER_ID).toBeUndefined();
    expect(e.IG_ACCESS_TOKEN).toBeUndefined();
    expect(e.CHANNEL_JID).toBeUndefined();
  });

  it('en production cada clave externa sigue siendo obligatoria', () => {
    for (const key of prodKeys) {
      const rest = Object.fromEntries(Object.entries(prod).filter(([k]) => k !== key));
      expect(() => parseEnv({ ...rest, PUBLIC_BASE_URL: 'https://x.test' })).toThrow(new RegExp(key));
    }
  });

  it('durante next build (NEXT_PHASE=phase-production-build) no exige claves de producción', () => {
    const e = parseEnv({
      NODE_ENV: 'production',
      NEXT_PHASE: 'phase-production-build',
      DATABASE_URL: minimalValidEnv.DATABASE_URL,
    });
    expect(e.DATABASE_URL).toBe(minimalValidEnv.DATABASE_URL);
    expect(e.GEMINI_API_KEY).toBeUndefined();
  });

  it('durante next build sigue exigiendo DATABASE_URL', () => {
    expect(() => parseEnv({ NODE_ENV: 'production', NEXT_PHASE: 'phase-production-build' })).toThrow(/DATABASE_URL/);
  });

  it('en production sin NEXT_PHASE y con claves faltantes sigue fallando', () => {
    expect(() => parseEnv({ NODE_ENV: 'production', DATABASE_URL: minimalValidEnv.DATABASE_URL })).toThrow(/PUBLIC_BASE_URL/);
  });

  it('con otra fase de Next (phase-production-server) sigue exigiendo las claves', () => {
    expect(() =>
      parseEnv({ NODE_ENV: 'production', NEXT_PHASE: 'phase-production-server', DATABASE_URL: minimalValidEnv.DATABASE_URL }),
    ).toThrow(/GEMINI_API_KEY/);
  });

  it('en development parsea solo con DATABASE_URL', () => {
    const e = parseEnv({ NODE_ENV: 'development', DATABASE_URL: minimalValidEnv.DATABASE_URL });
    expect(e.GEMINI_API_KEY).toBeUndefined();
    expect(e.PUBLIC_BASE_URL).toBe('http://localhost:3000');
  });
});

describe('directDatabaseUrl', () => {
  it('prefiere DATABASE_URL_UNPOOLED y si no está usa DATABASE_URL', () => {
    expect(directDatabaseUrl(parseEnv(minimalValidEnv))).toBe(minimalValidEnv.DATABASE_URL);
    const e = parseEnv({ ...minimalValidEnv, DATABASE_URL_UNPOOLED: 'postgres://directa/db' });
    expect(directDatabaseUrl(e)).toBe('postgres://directa/db');
  });
});

it.each([
  ['web local y base remota: falla', 'http://localhost:3000', 'postgres://u:p@db.example.com/x', true],
  ['web pública y base remota', 'https://x.test', 'postgres://u:p@db.example.com/x', false],
  ['web local y base local', 'http://localhost:3000', 'postgres://u:p@localhost:5432/x', false],
])('checkPublicBaseUrl, %s', (_caso, PUBLIC_BASE_URL, DATABASE_URL, falla) => {
  const check = () => checkPublicBaseUrl({ PUBLIC_BASE_URL, DATABASE_URL });
  if (falla) expect(check).toThrow('PUBLIC_BASE_URL');
  else expect(check).not.toThrow();
});

describe('requireEnv', () => {
  it('falla con mensaje claro si falta la clave', () => {
    const e = parseEnv(minimalValidEnv);
    expect(() => requireEnv('GEMINI_API_KEY', e)).toThrow('Falta la variable de entorno GEMINI_API_KEY. Completala en .env');
  });

  it('devuelve el valor si existe', () => {
    const e = parseEnv({ ...minimalValidEnv, GEMINI_API_KEY: 'k' });
    expect(requireEnv('GEMINI_API_KEY', e)).toBe('k');
  });
});
