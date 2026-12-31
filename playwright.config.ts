import { defineConfig } from '@playwright/test'
const remote = process.env.REVIEW_URL
if (remote && !/^http:\/\/127\.0\.0\.1:\d+$/.test(remote)) throw Error('Use a local Fly proxy.')
export default defineConfig({
  testDir: './e2e',
  workers: 1,
  reporter: 'line',
  timeout: 75000,
  expect: { timeout: 15000 },
  use: {
    baseURL: remote ?? 'http://127.0.0.1:3193',
    launchOptions: { executablePath: process.env.CHROMIUM_PATH },
    screenshot: 'only-on-failure',
    trace: remote ? 'off' : 'retain-on-failure',
  },
  webServer: remote ? undefined : { command: 'node e2e/local.ts', url: 'http://127.0.0.1:3193/healthz' },
})
