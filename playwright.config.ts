import { defineConfig } from '@playwright/test'
import { createRequire } from 'node:module'
import path from 'node:path'

const require = createRequire(import.meta.url)
const node = JSON.stringify(process.execPath)
const signalCommand = `${node} ${JSON.stringify(require.resolve('tsx/cli'))} tests/signal-server.ts`
const viteCommand = `${node} ${JSON.stringify(path.join(path.dirname(require.resolve('vite/package.json')), 'bin/vite.js'))} --host 127.0.0.1 --port 5173 --strictPort`

export default defineConfig({
  testDir: './tests/e2e',
  fullyParallel: false,
  workers: 1,
  timeout: 45000,
  expect: { timeout: 10000 },
  reporter: [['list']],
  use: {
    baseURL: 'http://127.0.0.1:5173',
    headless: true,
    launchOptions: process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH ? { executablePath: process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH } : {},
    trace: 'retain-on-failure',
    screenshot: 'only-on-failure',
  },
  webServer: [
    { command: signalCommand, url: 'http://127.0.0.1:9001/yijian', reuseExistingServer: !process.env.CI },
    { command: viteCommand, url: 'http://127.0.0.1:5173', reuseExistingServer: !process.env.CI,
      env: { VITE_PEER_HOST: '127.0.0.1', VITE_PEER_PORT: '9001', VITE_PEER_PATH: '/yijian', VITE_PEER_SECURE: 'false', VITE_ICE_SERVERS: '[]' } },
  ],
})
