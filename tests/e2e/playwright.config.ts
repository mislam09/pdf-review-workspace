import { defineConfig, devices } from '@playwright/test';
import { APP_URL } from './support/environment';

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
    actionTimeout: 15_000,
    viewport: { width: 1360, height: 860 },
    trace: 'retain-on-failure',
    screenshot: 'only-on-failure',
  },
  projects: [
    { name: 'full', testIgnore: [/local-edition/, /outage/], use: { baseURL: APP_URL } },
    // The positions of marks once more on a screen with twice as many pixels.
    { name: 'high-density', testMatch: /(local-review|export)\.spec/, use: { baseURL: APP_URL, deviceScaleFactor: 2 } },
    // These specs stop and restart the shared server, so they run alone after everything else.
    { name: 'outage', testMatch: /outage/, dependencies: ['full', 'high-density'], workers: 1, use: { baseURL: APP_URL } },
    { name: 'local-edition', testMatch: /local-edition/ },
  ],
});
