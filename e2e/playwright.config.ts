import { defineConfig } from '@playwright/test'

// Set E2E_PORT to reuse a server that is already running while writing tests.
const port = process.env.E2E_PORT ?? '4399'
const baseURL = `http://127.0.0.1:${port}/mattcut/`

export default defineConfig({
  testDir: '.',
  outputDir: `.results/${process.env.E2E_RUN ?? 'artifacts'}`,
  globalSetup: './setup.ts',
  fullyParallel: true,
  workers: 8,
  retries: 0,
  timeout: 60_000,
  expect: { timeout: 8_000 },
  reporter: [['list'], ['json', { outputFile: `.results/${process.env.E2E_RUN ?? 'results'}.json` }]],
  use: {
    baseURL,
    // The full Chromium build. The separate headless shell is not needed.
    channel: 'chromium',
    viewport: { width: 1440, height: 900 },
    actionTimeout: 8_000,
    serviceWorkers: 'block',
    acceptDownloads: true,
    screenshot: 'only-on-failure',
    launchOptions: { args: ['--mute-audio', '--use-fake-device-for-media-stream', '--use-fake-ui-for-media-stream'] },
  },
  projects: [
    { name: 'browser', testDir: './browser' },
    { name: 'desktop', testDir: './desktop', workers: 2 },
    // Measures how long the page is busy, so it waits until nothing else uses the processor.
    { name: 'timing', testDir: './timing', workers: 1, dependencies: ['browser', 'desktop'] },
  ],
  webServer: {
    command: process.env.E2E_PORT
      ? `npm --prefix ../web run preview -- --host 127.0.0.1 --port ${port} --strictPort`
      : `npm --prefix ../web run build && npm --prefix ../web run preview -- --host 127.0.0.1 --port ${port} --strictPort`,
    url: baseURL,
    timeout: 180_000,
    reuseExistingServer: !!process.env.E2E_PORT,
  },
})
