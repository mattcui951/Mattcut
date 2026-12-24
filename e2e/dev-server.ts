import { createRequire } from 'node:module'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import type { AddressInfo } from 'node:net'
import { root } from './paths'

/** Serves the source files with Vite on a free port, for tests that import app modules. */
export async function devServer() {
  const web = join(root, 'web')
  const vite = createRequire(join(web, 'package.json')).resolve('vite')
  const { createServer } = await import(pathToFileURL(vite).href)
  const cacheDir = mkdtempSync(join(tmpdir(), 'mattcut-vite-'))
  const server = await createServer({
    root: web, cacheDir, logLevel: 'error',
    // The tested modules need no packages made ready, and that work could outlive the server.
    optimizeDeps: { noDiscovery: true, include: [] },
    server: { host: '127.0.0.1', port: 0, strictPort: false, hmr: false, watch: null },
  })
  await server.listen()
  return {
    url: `http://127.0.0.1:${(server.httpServer.address() as AddressInfo).port}/mattcut/`,
    async close() {
      await server.close()
      rmSync(cacheDir, { recursive: true, force: true })
    },
  }
}
