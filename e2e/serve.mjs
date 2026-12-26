// The web server of the tests: node serve.mjs <port> <process number of the run> [build].
// Playwright ends it with the run. If the run was killed, it sees that by itself and ends too, so that the port is free for the next run.
import { execFileSync, spawn, spawnSync } from 'node:child_process'
import { existsSync, realpathSync } from 'node:fs'
import { createRequire } from 'node:module'
import { join } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

function isAlive(pid) {
  try {
    process.kill(pid, 0)
    return true
  } catch (error) {
    return error.code === 'EPERM'
  }
}

/** Ends a process that this one started, with all its children. */
function endTree(pid) {
  if (process.platform === 'win32') return spawnSync('taskkill', ['/pid', String(pid), '/T', '/F'], { stdio: 'ignore', windowsHide: true })
  const all = execFileSync('ps', ['-A', '-o', 'pid=,ppid='], { encoding: 'utf8' }).trim().split('\n').map((line) => line.trim().split(/\s+/).map(Number))
  const tree = [pid]
  for (const one of tree) tree.push(...all.filter(([, parent]) => parent === one).map(([child]) => child))
  for (const one of tree) try { process.kill(one, 'SIGKILL') } catch {}
}

/** Runs the build command, if there is one, and then the server, for as long as the watched process lives. */
export async function serve({ watch, build, start }) {
  let building
  // The other end of the output is gone when the run was killed.
  for (const output of [process.stdout, process.stderr]) output.on('error', () => {})
  setInterval(() => {
    if (isAlive(watch)) return
    if (building) endTree(building.pid)
    process.exit()
  }, 1000)
  if (build) {
    building = spawn(build, { shell: true, stdio: 'inherit' })
    const code = await new Promise((done) => building.on('exit', done))
    building = undefined
    if (code !== 0) process.exit(code ?? 1)
  }
  await start()
}

if (process.argv[1] && realpathSync(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const [port, watch, build] = process.argv.slice(2)
  const web = join(import.meta.dirname, '../web')
  await serve({
    watch: Number(watch),
    build: build && 'npm --prefix ../web run build',
    async start() {
      if (!existsSync(join(web, 'dist'))) throw new Error('There is no build in web/dist.')
      process.chdir(web)
      const vite = createRequire(join(web, 'package.json')).resolve('vite')
      const { preview } = await import(pathToFileURL(vite).href)
      const server = await preview({ root: web, preview: { host: '127.0.0.1', port: Number(port), strictPort: true } })
      server.printUrls()
    },
  })
}
