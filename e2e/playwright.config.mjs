import { defineConfig } from '@playwright/test';

export default defineConfig({
  use: {
    baseURL: process.env.MODELPORT_URL ?? 'http://localhost:8080',
    viewport: { width: 1440, height: 900 },
    colorScheme: 'light',
    screenshot: 'only-on-failure',
    permissions: ['clipboard-read', 'clipboard-write'],
  },
  reporter: 'list',
  workers: 1,
  retries: 0,
  timeout: 60_000,
  outputDir: (process.env.RESULTS_DIR ?? 'test-results') + '/playwright',
});
