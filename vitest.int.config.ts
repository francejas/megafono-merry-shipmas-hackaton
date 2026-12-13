import { defineConfig } from 'vitest/config';
import { fileURLToPath } from 'node:url';

const testDbUrl = process.env.TEST_DATABASE_URL ?? 'postgres://alertas:alertas@localhost:5432/alertas_test';

export default defineConfig({
  resolve: { alias: { '@': fileURLToPath(new URL('.', import.meta.url)) } },
  test: {
    include: ['tests/integration/**/*.test.ts'],
    globalSetup: 'tests/integration/global-setup.ts',
    setupFiles: ['tests/integration/setup.ts'],
    env: { NODE_ENV: 'test', META_APP_SECRET: 'test-app-secret', WA_VERIFY_TOKEN: 'test-verify-token', DATABASE_URL: testDbUrl },
    // Una sola base compartida: los archivos corren en serie.
    fileParallelism: false,
  },
});
