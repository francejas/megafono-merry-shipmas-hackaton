import { defineConfig } from 'vitest/config';
import { fileURLToPath } from 'node:url';

export default defineConfig({
  resolve: { alias: { '@': fileURLToPath(new URL('.', import.meta.url)) } },
  test: {
    include: ['tests/**/*.test.ts'],
    exclude: ['tests/integration/**', 'node_modules/**'],
    env: { NODE_ENV: 'test', META_APP_SECRET: 'test-app-secret', WA_VERIFY_TOKEN: 'test-verify-token', DATABASE_URL: 'postgres://alertas:alertas@localhost:5432/alertas_test' },
  },
});
