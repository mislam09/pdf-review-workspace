import { defineConfig, devices } from '@playwright/test';
import { APP_URL, LOCAL_EDITION_URL } from './support/environment';

/**
 * Every test runs against production builds: the container image with a real PostgreSQL
 * database, and the static edition served from a GitHub Pages style path. Service workers
 * stay enabled and no request is mocked.
 */
export default defineConfig({
  testDir: './specs',
  globalSetup: './global-setup.ts',
  fullyParallel: false,
  workers: process.env.CI ? 2 : 4,
  forbidOnly: Boolean(process.env.CI),
  retries: 0,
  timeout: 60_000,
  expect: { timeout: 10_000 },
  reporter: [['list'], ['html', { open: 'never' }]],
  use: {
    ...devices['Desktop Chrome'],
    viewport: { width: 1360, height: 860 },
    trace: 'retain-on-failure',
    screenshot: 'only-on-failure',
  },
  projects: [
    { name: 'full', testIgnore: [/local-edition/, /outage/], use: { baseURL: APP_URL } },
    // These specs stop and restart the shared server, so they run alone after everything else.
    { name: 'outage', testMatch: /outage/, dependencies: ['full'], workers: 1, use: { baseURL: APP_URL } },
    { name: 'local-edition', testMatch: /local-edition/, use: { baseURL: LOCAL_EDITION_URL } },
  ],
});
