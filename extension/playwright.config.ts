import { defineConfig } from '@playwright/test';
export default defineConfig({
  testDir: 'tests/e2e', workers: 3, fullyParallel: true, timeout: 20_000, reporter: 'list',
  webServer: { command: 'node ../test-pages/serve.mjs', url: 'http://localhost:5599', env: { PORT: '5599' } },
});
