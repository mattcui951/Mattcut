import { defineConfig } from '@playwright/test'
import { refuseWindow } from './full-browser.cjs'
import { oneFullRun } from './one-full-run.cjs'

refuseWindow(process.argv, process.env)
// Before Playwright empties the result folder and starts the build.
await oneFullRun(process.argv, process.env)

// Set E2E_PORT to reuse a server that is already running while writing tests.
const port = process.env.E2E_PORT ?? '4399'
const baseURL = `http://127.0.0.1:${port}/mattcut/`

// The headless shell draws in software unless it is told to use the graphics card. Colors, repeated exports and encoding differ there.
const launchOptions = {
  args: ['--mute-audio', '--use-fake-device-for-media-stream', '--use-fake-ui-for-media-stream', '--enable-gpu', '--use-gl=angle', '--use-angle=d3d11'],
}

export default defineConfig({
  testDir: '.',
  outputDir: `.results/${process.env.E2E_RUN ?? 'artifacts'}`,
  globalSetup: './setup.ts',
  fullyParallel: true,
  workers: 6,
  retries: 0,
  timeout: 60_000,
  expect: { timeout: 8_000 },
  reporter: [['list'], ['json', { outputFile: `.results/${process.env.E2E_RUN ?? 'results'}.json` }]],
  use: {
    baseURL,
    // No channel, so this is the headless shell. Full Chromium, Chrome and Edge test the Windows account
    // for a blank password in every new profile, and ten of those tries lock the account.
    viewport: { width: 1440, height: 900 },
    actionTimeout: 8_000,
    serviceWorkers: 'block',
    acceptDownloads: true,
    screenshot: 'only-on-failure',
    trace: 'retain-on-failure',
  },
  projects: [
    { name: 'browser', testDir: './browser', use: { launchOptions } },
    { name: 'desktop', testDir: './desktop', workers: 2 },
    // Measures how long the page is busy, so it waits until nothing else uses the processor.
    // The trace alone takes DRG-13 over its 60 s limit.
    { name: 'timing', testDir: './timing', workers: 1, use: { launchOptions, trace: 'off' }, dependencies: ['browser', 'desktop'] },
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
