import { strict as assert } from 'node:assert'
import { spawn, spawnSync, type ChildProcess } from 'node:child_process'
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { createServer, type AddressInfo, type Server, type Socket } from 'node:net'
import { tmpdir } from 'node:os'
import { basename, dirname, join, resolve } from 'node:path'
import { after, afterEach, test } from 'node:test'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { isFull, lineFor, optionsWithValue, testFiles } from '../../e2e/one-full-run.cjs'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '../..')
const script = join(root, 'e2e/one-full-run.cjs')
const temporary = mkdtempSync(join(tmpdir(), 'mattcut-one-run-'))
const started: ChildProcess[] = []
const servers: Server[] = []
const alive = (pid: number) => { try { process.kill(pid, 0); return true } catch { return false } }
const wait = (ms: number) => new Promise((done) => setTimeout(done, ms))
async function until(what: string, check: () => unknown, ms = 15_000) {
  for (const end = Date.now() + ms; !check(); await wait(50)) assert.ok(Date.now() < end, 'waited too long until ' + what)
}
afterEach(() => {
  for (const child of started.splice(0)) child.kill('SIGKILL')
  for (const server of servers.splice(0)) server.close()
})
after(() => rmSync(temporary, { recursive: true, force: true, maxRetries: 10 }))

// ---- What counts as a full run ----

const e2e = resolve('/made/up/e2e')
const files = {
  browser: ['audio', 'blade', 'text'].map((name) => join(e2e, 'browser', name + '.spec.ts')),
  desktop: [join(e2e, 'desktop/desktop.spec.ts')],
  timing: ['drag', 'playback'].map((name) => join(e2e, 'timing', name + '.spec.ts')),
}
const never = () => { throw new Error('asked for the tests of timing') }
const decide = (args: string[], timingLeft: (args: string[]) => boolean = never, cwd = e2e) => isFull(args, { e2e, cwd, files, timingLeft })

for (const args of [
  [], ['--project=browser'], ['--project', 'browser'], ['--project=desktop'], ['--project', 'desktop', 'browser'], ['--project', 'browser', '--project=timing'],
  ['--project=BROWSER'], ['--project=b*'], ['--project', '*'], ['--project=timing'], ['--project', 'timing', '--no-deps', '--project', 'desktop'],
  ['--no-deps'], ['--shard=1/2'], ['--shard', '2/2', '--project=browser'], ['--grep-invert', 'BLD'], ['-G', 'BLD'], ['-GBLD'], ['--last-failed'], ['--only-changed'],
  ['--only-changed', 'main'], ['--only-changed=main'], ['--grep='], ['-g', ''],
  // The value of an option is not a file.
  ['--workers', '2'], ['-j', '2'], ['-j2'], ['--reporter', 'line'], ['--output', 'browser/blade.spec.ts'], ['--config', 'playwright.config.ts'], ['-c', '.'],
  ['--trace', 'on'], ['--retries', '1'], ['--timeout', '0'], ['--repeat-each', '2'], ['--max-failures', '1'], ['--global-timeout', '9'], ['--tsconfig', 'a.json'],
  ['--shuffle', '5'], ['--shuffle', '-5'], ['-u', 'all'], ['--update-snapshots', 'all'], ['-uall'], ['-x'], ['-xj', '2'], ['--quiet'],
  ['--grep-invert', '-g'], ['--add-reporter', 'dot'], ['--last-failed-file', 'a.json'], ['--test-list', 'a.txt'],
  // Playwright leaves out what comes after two dashes.
  ['--', 'browser/blade.spec.ts'], ['--', '-g', 'BLD-01'],
  // Folders of a project, and folders above it.
  ['browser'], ['browser/'], ['./browser'], ['desktop'], ['desktop/'], ['.'], ['./'], ['..'], [e2e], [join(e2e, 'desktop')], [e2e + '/browser/'],
  ['--project=desktop', 'desktop'], ['--project=browser', '.'], ['browser/blade.spec.ts', 'desktop'], ['desktop', '--shard=1/2'], ['browser', '--last-failed'],
  // Every file of a project with more than one.
  ['browser/audio.spec.ts', 'browser/blade.spec.ts', 'browser/text.spec.ts'], ['audio', 'BLADE', 'text'], ['spec'], ['spec.ts'], ['/BROWSER/i'], ['browser/.*'],
  ['--project=browser', 'a', 'x'],
])
  test('full: ' + args.join(' '), () => assert.equal(decide(args), true))

for (const args of [
  ['--project=timing', '--no-deps'], ['--no-deps', '--project', 'timing'], ['--project=timing', '--no-deps', 'timing'], ['--project=timing', '--no-deps', '-g', 'DRG-13'],
  ['--project=browser', '-g', 'BLD-01'], ['--project', 'browser', '-gBLD-01'], ['--project=browser', '--grep', 'BLD-01'], ['--project=desktop', '--grep=x'],
  ['--project=browser', '-xg', 'BLD-01'], ['--no-deps', '-g', 'BLD-01'], ['--project=browser', '-g', '--no-deps'], ['--project=browser', 'browser', '-g', 'x'],
  ['browser/blade.spec.ts'], ['blade'], ['browser/blade.spec.ts:12'], ['browser/audio.spec.ts', 'browser/blade.spec.ts:4:2'], ['--project', 'browser', '-x', 'blade'],
  ['desktop/desktop.spec.ts'], ['desktop.spec'], ['--project=desktop', 'desktop/desktop.spec.ts'], ['--project=desktop', 'desktop/desktop.spec.ts:20'], ['--project=desktop', 'spec'],
  ['--project=browser', 'desktop'], ['--project=desktop', 'browser'], ['--project=browser', '--shard=1/2', 'blade'], ['--workers', '2', 'blade'],
  ['-u', 'all', 'blade'], ['--quiet', 'blade'], ['nothing-has-this-name'], ['('],
])
  test('not full: ' + args.join(' '), () => assert.equal(decide(args), false))

test('timing brings browser and desktop in completely when one of its tests is left', () => {
  for (const args of [['-g', 'DRG-13'], ['--grep=x'], ['timing/drag.spec.ts'], ['timing'], ['drag:4'], ['--project=timing', '-g', 'x'], ['--project=timing', 'drag', '--shard=1/2'], ['blade', 'drag']]) {
    assert.equal(decide(args, () => true), true, args.join(' '))
    assert.equal(decide(args, () => false), false, args.join(' '))
  }
})

test('the question about timing carries the files, lines and titles, and the config', () => {
  let asked: string[] = []
  decide(['-xgDRG', '-G', 'CPY', '--project', 'timing', 'browser', '--reporter', 'line', '--shard', '1/2', '--only-changed', '--add-reporter=dot', '-c', 'a.ts', 'drag:4', '--', 'text'],
    (args) => { asked = args; return true })
  assert.deepEqual(asked, ['--config=a.ts', '--grep=DRG', '--grep-invert=CPY', 'drag:4'])
})

test('a relative folder also counts from the folder of the command', () => {
  assert.equal(decide(['e2e/desktop'], never, dirname(e2e)), true)
  assert.equal(decide(['e2e'], never, dirname(e2e)), true)
})

test('reads the real folders', () => {
  const found = testFiles()
  assert.deepEqual(Object.keys(found), ['browser', 'desktop', 'timing'])
  assert.ok(found.desktop.includes(join(root, 'e2e/desktop/desktop.spec.ts')) && found.desktop.length > 1)
  assert.ok(found.browser.includes(join(root, 'e2e/browser/blade.spec.ts')) && found.browser.length > 1)
  assert.ok(found.timing.includes(join(root, 'e2e/timing/drag.spec.ts')))
  assert.ok(Object.values(found).flat().every((file) => /\.spec\.ts$/.test(file as string)))
})

test('every real file of desktop by name is a full run, one alone is not', () => {
  const found = testFiles()
  const named = found.desktop.map((file: string) => 'desktop/' + basename(file))
  const real = (args: string[]) => isFull(args, { e2e: join(root, 'e2e'), cwd: join(root, 'e2e'), files: found, timingLeft: never })
  assert.equal(real(named), true)
  for (const file of named) assert.equal(real([file]), false, file)
})

const program = join(root, 'e2e/node_modules/playwright/lib/program.js')
test('knows the options of the installed Playwright', { skip: !existsSync(program) && 'the packages of e2e are not installed' }, () => {
  const list = /const testOptions = \[([\s\S]*?)\n\];/.exec(readFileSync(program, 'utf8'))![1]
  const real = [...list.matchAll(/^ {2}\["(?:-(\w), )?(?:--([\w-]+))?(?: ([<[])[^"]*?(\.\.\.)?[>\]])?"/gm)]
    .filter((one) => one[3]).map(([, short, long, kind, many]) => [long, { short, optional: kind === '[', many: !!many }])
  assert.ok(real.length > 20)
  const known = Object.entries(optionsWithValue).map(([long, { short, optional = false, many = false }]: any) => [long, { short, optional, many }])
  assert.deepEqual(Object.fromEntries(known), Object.fromEntries(real))
})

// ---- The lock, between real processes ----

const freePort = () => new Promise<number>((done) => {
  const server = createServer().listen(0, '127.0.0.1', () => { const { port } = server.address() as AddressInfo; server.close(() => done(port)) })
})
type Run = ChildProcess & { text: string; ended: Promise<number | null> }

/** Starts a process that asks for its run as the config does, prints "started" and goes on with some work. */
function run(port: number, args: string[], { env = {}, then = '', from = script, argv = ['node', 'cli.js', 'test'] }: { env?: Record<string, string>; then?: string; from?: string; argv?: string[] } = {}): Run {
  const code = `const { oneFullRun } = require(${JSON.stringify(from)})
    oneFullRun(${JSON.stringify([...argv, ...args])}, ${JSON.stringify(env)}, ${port}).then(() => { console.log('started'); ${then} },
      (error) => { process.stdout.write(require('util').inspect(error)); process.exitCode = 3 })`
  const child = spawn(process.execPath, ['-e', code], { stdio: ['pipe', 'pipe', 'inherit'] }) as unknown as Run
  child.text = ''
  child.stdout!.on('data', (part) => { child.text += part })
  child.ended = new Promise((done) => child.on('close', done))
  started.push(child)
  return child
}
const stay = 'setInterval(() => {}, 1000)'
const holds = (child: Run) => until('the run started', () => child.text.includes('started'))
async function holder(port: number, more: Parameters<typeof run>[2] = {}) {
  const first = run(port, [], { then: stay, ...more })
  await holds(first)
  return first
}
const now = () => {
  const time = new Date(), two = (n: number) => String(n).padStart(2, '0')
  return `${time.getFullYear()}-${two(time.getMonth() + 1)}-${two(time.getDate())} ${two(time.getHours())}:${two(time.getMinutes())}`
}
/** The text without its time, after a look at the time. */
function checkTime(text: string, from: string) {
  const since = /^Since: (.*)$/m.exec(text)![1]
  assert.ok(since >= from && since <= now(), since)
  return text.replace(since, 'TIME')
}
const already = (pid: number) => 'A full MattCut test run is already going on this PC, so this one was not started.\n' +
  `Folder: ${root}\nSince: TIME\nProcess: ${pid}\nStart this run again when that one has ended.`
const foreign = (port: number) => `Another program uses port ${port} on 127.0.0.1, so MattCut cannot tell whether a full test run is going. This run was not started.`

test('a second full run is refused and names the first, with E2E_PORT and E2E_RUN too', async () => {
  const port = await freePort(), from = now(), first = await holder(port)
  for (const more of [{}, { env: { E2E_PORT: '4401', E2E_RUN: 'other' } }]) {
    const second = run(port, ['--project=desktop'], more)
    assert.equal(await second.ended, 3)
    assert.equal(checkTime(second.text, from), already(first.pid!))
  }
})

test('the port is free again after a normal end, an error and a kill', async () => {
  const port = await freePort()
  assert.equal(await run(port, [], { then: 'setTimeout(() => {}, 100)' }).ended, 0)
  assert.equal(await run(port, [], { then: 'process.stderr.write = () => true; setTimeout(() => { throw new Error() }, 100)' }).ended, 1)
  // A process that the run started and that outlives it does not hold the port.
  const pidFile = join(temporary, 'child')
  const killed = await holder(port, { then: `require('fs').writeFileSync(${JSON.stringify(pidFile)}, String(require('child_process').spawn(process.execPath, ['-e', '${stay}'], { stdio: 'ignore', detached: true }).pid)); ${stay}` })
  await until('the child started', () => existsSync(pidFile) && readFileSync(pidFile, 'utf8'))
  const child = Number(readFileSync(pidFile, 'utf8'))
  try {
    killed.kill('SIGKILL')
    await killed.ended
    assert.ok(alive(child))
    await holder(port)
  } finally { process.kill(child, 'SIGKILL') }
})

test('the first run answers while its main thread is blocked', async () => {
  const port = await freePort()
  const first = await holder(port, { then: "require('child_process').execFileSync(process.execPath, ['-e', 'process.stdin.resume()'], { stdio: ['inherit', 'ignore', 'ignore'] })" })
  await wait(300)
  const second = run(port, [])
  assert.equal(await second.ended, 3)
  assert.match(second.text, new RegExp(`^Process: ${first.pid}$`, 'm'))
  first.stdin!.end()
  assert.equal(await first.ended, 0)
})

/** Another program on this port that treats every connection in its own way. */
const other = (port: number, on: (socket: Socket) => void) => new Promise<void>((done) => {
  servers.push(createServer((socket) => { socket.on('error', () => {}).unref(); on(socket) }).listen(port, '127.0.0.1', done))
})

test('beside another program a full run is refused and a smaller one starts', async () => {
  const check = async (what: string, on: (socket: Socket) => void) => {
    const port = await freePort()
    await other(port, on)
    const full = run(port, []), small = run(port, ['blade'])
    assert.equal(await full.ended, 3, what)
    assert.equal(full.text, foreign(port), what)
    assert.equal(await small.ended, 0, what)
    assert.equal(small.text, 'started\n', what)
  }
  // Each of these two takes the 5 seconds that a run waits.
  await Promise.all([check('silent', () => {}), check('no end', (socket) => { socket.write('x'.repeat(100)) })])
  await check('closes at once', (socket) => socket.end())
  for (const answer of ['HTTP/1.1 400 Bad Request\r\n\r\n', '{"name":"something"}\n', 'null\n']) await check(answer, (socket) => socket.end(answer))
})

test('another error while listening is named', async () => {
  const refused = run(70000, [])
  assert.equal(await refused.ended, 3)
  assert.equal(refused.text, foreign(70000) + ' (ERR_SOCKET_BAD_PORT)')
})

// ---- A smaller run ----

const smaller = (pid: number, port: number, folder = root) =>
  'A full MattCut test run is going on this PC, so a smaller run needs its own port and its own run name. It was not started.\n' +
  `Folder: ${folder}\nSince: TIME\nProcess: ${pid}\nIt uses the build that is already in web/dist. Start it like this:\n` +
  `Bash: E2E_PORT=${port} E2E_RUN=beside-${port} npx playwright test blade -g 'a b'\n` +
  `PowerShell: $env:E2E_PORT='${port}'; $env:E2E_RUN='beside-${port}'; npx playwright test blade -g 'a b'`

/** The first free port from 4400 up, which the message has to name. */
async function suggested(not: number[] = []) {
  for (let port = 4400; ; port++) {
    if (not.includes(port)) continue
    const server = createServer()
    const free = await new Promise((done) => server.once('error', () => done(false)).listen(port, '127.0.0.1', () => done(true)))
    if (free) return new Promise<number>((done) => server.close(() => done(port)))
  }
}

test('a smaller run beside a full run needs its own port and its own run name', async () => {
  const port = await freePort(), from = now()
  const small = async (env: Record<string, string>) => {
    const child = run(port, ['blade', '-g', 'a b'], { env }), code = await child.ended
    return code ? checkTime(child.text, from) : child.text
  }
  // Nothing goes on, so it starts as always.
  assert.equal(await small({}), 'started\n')

  let first = await holder(port)
  const refused = smaller(first.pid!, await suggested())
  for (const env of [{}, { E2E_PORT: '4777' }, { E2E_RUN: 'mine' }, { E2E_PORT: '', E2E_RUN: 'mine' }, { E2E_PORT: '4399', E2E_RUN: 'mine' }] as Record<string, string>[])
    assert.equal(await small(env), refused, JSON.stringify(env))
  // Without a run name the full run writes to these two.
  for (const E2E_RUN of ['artifacts', 'results', 'Results']) assert.equal(await small({ E2E_PORT: '4777', E2E_RUN }), refused, E2E_RUN)
  assert.equal(await small({ E2E_PORT: '4777', E2E_RUN: 'mine' }), 'started\n')
  first.kill('SIGKILL')
  await first.ended

  first = await holder(port, { env: { E2E_PORT: '4400', E2E_RUN: 'Mine' } })
  const second = smaller(first.pid!, await suggested([4400]))
  for (const env of [{ E2E_PORT: '4400', E2E_RUN: 'mine' }, { E2E_PORT: '4777', E2E_RUN: 'mine' }])
    assert.equal(await small(env), second, JSON.stringify(env))
  for (const E2E_RUN of ['other', 'artifacts']) assert.equal(await small({ E2E_PORT: '4777', E2E_RUN }), 'started\n')
})

test('a second smaller run gets another port and another name than the first', async () => {
  const port = await freePort(), from = now(), one = await suggested(), first = await holder(port)
  const refused = async (pid: number, next: number) => {
    const child = run(port, ['blade', '-g', 'a b'])
    assert.equal(await child.ended, 3)
    assert.equal(checkTime(child.text, from), smaller(pid, next))
  }
  await refused(first.pid!, one)
  // The server of the first smaller run.
  await other(one, () => {})
  const two = await suggested()
  assert.notEqual(two, one)
  await refused(first.pid!, two)

  // The full run itself has the name that comes next.
  first.kill('SIGKILL')
  await first.ended
  const named = await holder(port, { env: { E2E_RUN: 'Beside-' + two } })
  await refused(named.pid!, await suggested([two]))
})

test('in another folder the run name may be the same, but not the port', async () => {
  const port = await freePort(), from = now(), copy = join(temporary, 'copy')
  cpSync(script, join(copy, 'e2e/one-full-run.cjs'))
  for (const name of ['browser', 'desktop', 'timing']) mkdirSync(join(copy, 'e2e', name))
  const first = await holder(port, { from: join(copy, 'e2e/one-full-run.cjs'), env: { E2E_RUN: 'mine' } })
  const child = run(port, ['blade'], { env: { E2E_PORT: '4777', E2E_RUN: 'mine' } })
  assert.equal(await child.ended, 0)
  const refused = run(port, ['blade', '-g', 'a b'], { env: { E2E_PORT: '4399', E2E_RUN: 'mine' } })
  assert.equal(await refused.ended, 3)
  assert.equal(checkTime(refused.text, from), smaller(first.pid!, await suggested(), copy))
})

test('only the main process of playwright test looks at the lock, and --list and --help do not', async () => {
  const port = await freePort()
  await holder(port)
  for (const argv of [['node', 'workerProcessEntry.js'], ['node', 'loaderProcessEntry.js'], ['node', 'cli.js', 'show-report']]) {
    const child = run(port, [], { argv })
    assert.equal(await child.ended, 0, argv.join(' '))
    assert.equal(child.text, 'started\n')
  }
  for (const args of [['--list'], ['blade', '--list'], ['--help'], ['-h'], ['--project', 'browser', '-xh']]) {
    const child = run(port, args)
    assert.equal(await child.ended, 0, args.join(' '))
  }
  // As a value or as a file it is no such switch.
  assert.equal(await run(port, ['--grep-invert', '--list']).ended, 3)
})

// A stand-in for Playwright that shows what arrives after the shell and npx.
const words = ['browser/blade.spec.ts:12', '--grep=a b', "it's", '$HOME `x` $(y)', '[BLD-01] (a|b)', 'a;b', '*', '', '#x', '~', '@x', '{a,b}', '--', 'C:\\some folder\\x', 'x\\', '%PATH%', '第二天']
const bash = [process.env.ProgramFiles + '\\Git\\bin\\bash.exe', '/bin/bash'].find(existsSync)
for (const [shell, command, more] of [
  ['bash', bash, ['-c']], ['powershell', process.platform === 'win32' && 'powershell.exe', ['-NoProfile', '-Command']],
] as [string, string | undefined, string[]][])
  test('the line to start again keeps its arguments in ' + shell, { skip: !command && 'not on this computer' }, () => {
    const shown = join(temporary, shell + '.json'), show = join(temporary, 'show.cjs')
    writeFileSync(show, "require('fs').writeFileSync(process.argv[2], JSON.stringify([process.env.E2E_PORT, process.env.E2E_RUN, ...process.argv.slice(3)]))")
    const line = lineFor(shell, 4400, 'beside', words)
    const quoted = (path: string) => `'${path.replaceAll('\\', '/')}'`
    const node = (shell === 'bash' ? '' : '& ') + quoted(process.execPath)
    const direct = line.replace('npx playwright test', () => `${node} ${quoted(show)} ${quoted(shown)}`)
    assert.notEqual(direct, line)
    const { status, stderr } = spawnSync(command!, [...more, direct], { encoding: 'utf8' })
    assert.equal(status, 0, stderr)
    assert.deepEqual(JSON.parse(readFileSync(shown, 'utf8')), ['4400', 'beside', ...words])
  })

// ---- The web server ----

const module = pathToFileURL(join(root, 'e2e/serve.mjs')).href
/** Starts serve.mjs with a stand-in for the build, which starts a process of its own, and one for the server. */
function serving(watch: number, build: string) {
  const name = join(temporary, 'serve-' + started.length + '-' + watch), files = { build: name + '-build', child: name + '-child', server: name + '-server' }
  const write = (file: string) => `require('fs').writeFileSync(${JSON.stringify(file)}, String(process.pid));`
  writeFileSync(name + '-child.cjs', write(files.child) + stay)
  writeFileSync(name + '-build.cjs', `${write(files.build)} ${build}`.replace('CHILD', () => JSON.stringify(name + '-child.cjs')))
  writeFileSync(name + '.mjs', `import { writeFileSync } from 'node:fs'
    import { serve } from ${JSON.stringify(module)}
    await serve({ watch: ${watch}, build: 'node ' + ${JSON.stringify(JSON.stringify(name + '-build.cjs'))}, start: () => { writeFileSync(${JSON.stringify(files.server)}, ''); ${stay} } })`)
  const child = spawn(process.execPath, [name + '.mjs'], { stdio: 'ignore' })
  started.push(child)
  const ended = new Promise<number | null>((done) => child.on('close', done))
  return { child, files, ended, pid: (file: string) => existsSync(file) ? Number(readFileSync(file, 'utf8')) : 0 }
}
function idle() {
  const child = spawn(process.execPath, ['-e', stay], { stdio: 'ignore' })
  started.push(child)
  return child
}

test('the web server ends its build with all its children when the run is killed', async () => {
  const main = idle(), unrelated = idle()
  const { files, ended, pid } = serving(main.pid!, `require('child_process').spawn(process.execPath, [CHILD], { stdio: 'ignore' }); ${stay}`)
  await until('the build goes on', () => pid(files.build) && pid(files.child))
  assert.ok(!existsSync(files.server))
  main.kill('SIGKILL')
  await ended
  await until('the build ended', () => !alive(pid(files.build)) && !alive(pid(files.child)), 5000)
  assert.ok(alive(unrelated.pid!))
  assert.ok(!existsSync(files.server))
})

test('the web server starts after the build and ends when the run is killed', async () => {
  const main = idle(), unrelated = idle()
  const { child, files, ended } = serving(main.pid!, '')
  await until('the server started', () => existsSync(files.server))
  await wait(1500)
  assert.ok(alive(child.pid!))
  main.kill('SIGKILL')
  await ended
  assert.ok(alive(unrelated.pid!))
})

test('the web server does not start after a build that failed, and ends with its exit code', async () => {
  const { files, ended } = serving(process.pid, 'process.exit(7)')
  assert.equal(await ended, 7)
  assert.ok(!existsSync(files.server))
})
