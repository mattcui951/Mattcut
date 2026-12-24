import { createServer } from 'node:http'
import { readFile } from 'node:fs/promises'
import type { AddressInfo } from 'node:net'
import { extname, join } from 'node:path'
import { root } from './paths'

const types: Record<string, string> = {
  '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.mp4': 'video/mp4', '.jpg': 'image/jpeg',
  '.wav': 'audio/wav', '.svg': 'image/svg+xml', '.woff2': 'font/woff2',
}

/** Serves web/dist, then a second release whose entry script has a new name. */
export async function releaseServer() {
  const dist = join(root, 'web/dist')
  const html = await readFile(join(dist, 'index.html'), 'utf8')
  const entry = /assets\/(index-[\w-]+)\.js/.exec(html)![1]
  let published = false
  const server = createServer(async (request, response) => {
    const path = new URL(request.url!, 'http://localhost').pathname.replace(/^\/mattcut\//, '') || 'index.html'
    try {
      if (path.includes('..')) throw Error('outside dist')
      let body = await readFile(join(dist, path.replace('index-next', entry)))
      if (published && ['index.html', 'offline.js'].includes(path)) {
        let text = body.toString().replaceAll(`assets/${entry}.js`, 'assets/index-next.js')
        if (path === 'offline.js') text = text.replace(/"build":"/, '"build":"next')
        body = Buffer.from(text)
      }
      response.writeHead(200, { 'content-type': types[extname(path)] ?? 'application/octet-stream', 'cache-control': 'no-store' })
      response.end(body)
    } catch {
      response.writeHead(404).end()
    }
  })
  await new Promise<void>((ready) => server.listen(0, '127.0.0.1', ready))
  return {
    url: `http://127.0.0.1:${(server.address() as AddressInfo).port}/mattcut/`,
    publish: () => { published = true },
    close: () => new Promise<void>((done) => { server.closeAllConnections(); server.close(() => done()) }),
  }
}
