import { defineConfig, devices } from '@playwright/test'

const externalUrl = process.env.E2E_BASE_URL
const origin = externalUrl ?? 'http://127.0.0.1:3100'
const binary = process.env.RELEASE_BINARY ?? './target/release/kunemi_cloud_sandboxes'

export default defineConfig({
  testDir: './tests/e2e',
  forbidOnly: Boolean(process.env.CI),
  retries: process.env.CI ? 1 : 0,
  workers: 1,
  reporter: process.env.CI ? [['github'], ['html', { open: 'never' }]] : 'list',
  use: { baseURL: origin, trace: 'retain-on-failure' },
  projects: [{ name: 'chromium', use: { ...devices['Desktop Chrome'] } }],
  webServer: externalUrl
    ? undefined
    : {
        command: 'exec "$RELEASE_BINARY"',
        url: `${origin}/api/health`,
        timeout: 30_000,
        env: {
          RELEASE_BINARY: binary,
          APP_BIND: '127.0.0.1:3100',
          APP_ORIGIN: origin,
          APP_MODE: 'demo',
          APP_SERVE_WEB: 'true',
        },
      },
})
