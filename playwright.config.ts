import './e2e/browser/support/env';
import { defineConfig } from '@playwright/test';
import { BASE_URL } from './e2e/browser/support/env';

/**
 * Browser verification of the four evaluation/allocation workflows.
 * - Drives the installed Microsoft Edge (`channel: 'msedge'`); no browser download.
 * - global-setup.ts seeds synthetic data into `smvdu_setu_e2e_test` and starts the
 *   Vite dev server (Express mounted) against that database only, then stops it.
 * - Specs live under e2e/browser as *.spec.ts so `node --test` never picks them up.
 * Run: npm run test:browser
 */
export default defineConfig({
  testDir: './e2e/browser',
  testMatch: '**/*.spec.ts',
  globalSetup: './e2e/browser/global-setup.ts',
  fullyParallel: false,
  workers: 1,
  retries: 0,
  timeout: 90_000,
  expect: { timeout: 15_000 },
  reporter: [['list'], ['html', { open: 'never', outputFolder: 'playwright-report' }]],
  // Playwright wipes outputDir on every run; screenshots go to test-results/screenshots.
  outputDir: 'test-results/artifacts',
  use: {
    baseURL: BASE_URL,
    channel: 'msedge',
    headless: true,
    viewport: { width: 1440, height: 1000 },
    trace: 'retain-on-failure',
    screenshot: 'only-on-failure',
  },
});
