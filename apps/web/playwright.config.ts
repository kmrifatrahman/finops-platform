import { resolve } from 'node:path';
import { defineConfig, devices } from '@playwright/test';
import { config as loadDotenv } from 'dotenv';

loadDotenv({ path: resolve(import.meta.dirname, '../../.env'), quiet: true });

// Runs against an already running stack: `pnpm infra:up`, `pnpm db:migrate && pnpm db:seed`,
// then the API and web app. Locally it uses the installed Edge (no browser download); CI sets
// PLAYWRIGHT_CHANNEL=chromium after `playwright install chromium`.
export default defineConfig({
  testDir: './e2e',
  fullyParallel: false,
  workers: 1,
  retries: process.env.CI ? 1 : 0,
  reporter: process.env.CI ? 'github' : 'list',
  use: {
    baseURL: process.env.WEB_URL ?? 'http://localhost:3000',
    trace: 'retain-on-failure',
  },
  projects: [
    {
      name: 'browser',
      use: { ...devices['Desktop Chrome'], channel: process.env.PLAYWRIGHT_CHANNEL ?? 'msedge' },
    },
  ],
});
