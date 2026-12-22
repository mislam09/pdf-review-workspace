import { defineConfig, devices } from '@playwright/test';
import { APP_URL } from './support/environment';

/** Takes the pictures used in the documentation from the running production build: `npm run screenshots`. */
export default defineConfig({
  testDir: './screenshots',
  testMatch: /\.shots\.ts$/,
  globalSetup: './global-setup.ts',
  workers: 1,
  timeout: 120_000,
  reporter: 'list',
  use: { ...devices['Desktop Chrome'], baseURL: APP_URL, viewport: { width: 1280, height: 800 }, deviceScaleFactor: 2 },
});
