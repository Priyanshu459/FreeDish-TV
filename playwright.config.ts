import { defineConfig, devices } from '@playwright/test';

export default defineConfig({
  testDir: './tests/e2e',
  fullyParallel: false,
  workers: 1,
  forbidOnly: !!process.env.CI,
  retries: process.env.CI ? 1 : 0,
  reporter: [['list']],
  use: {
    baseURL: 'http://127.0.0.1:4178',
    trace: 'on-first-retry',
  },
  projects: [
    {
      name: 'chromium',
      use: {
        ...devices['Desktop Chrome'],
      },
    },
  ],
  webServer: {
    command: 'npm run build && node dist/server/index.js',
    url: 'http://127.0.0.1:4178/api/health',
    reuseExistingServer: false,
    timeout: 120_000,
    env: {
      PORT: '4178',
      HOST: '127.0.0.1',
      ALLOW_LOOPBACK_PROXY: '1',
      PROXY_ALLOW_LOCAL_TEST_PORTS: '4179',
    },
  },
});
