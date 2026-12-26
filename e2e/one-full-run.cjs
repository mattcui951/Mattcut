// Only one full run of the browser or desktop tests goes at a time on a PC, in whatever checkout.
// A full run listens on a port until its process ends, so the system itself frees the lock, also after a crash.
const { spawnSync } = require('node:child_process')
const { readdirSync } = require('node:fs')
const { connect, createServer } = require('node:net')
const { join, relative, isAbsolute, resolve } = require('node:path')
const { inspect, stripVTControlCharacters } = require('node:util')
const { isMainThread, parentPort, Worker, workerData } = require('node:worker_threads')

const lockPort = 4398
const lockName = 'mattcut-full-test-run'
const root = join(__dirname, '..')

/** The options of `playwright test` that take a value, as in testOptions of playwright/lib/program.js. */
const optionsWithValue = {
  'add-reporter': {}, browser: {}, config: { short: 'c' }, debug: { optional: true }, 'global-timeout': {}, grep: { short: 'g' }, 'grep-invert': { short: 'G' },
  'last-failed-file': {}, 'max-failures': {}, 'only-changed': { optional: true }, output: {}, project: { many: true }, 'repeat-each': {}, reporter: {},
  retries: {}, 'run-agents': {}, shard: {}, shuffle: { optional: true }, 'test-list': {}, 'test-list-invert': {}, timeout: {}, trace: {}, tsconfig: {},
  'ui-host': {}, 'ui-port': {}, 'update-snapshots': { short: 'u', optional: true }, 'update-source-method': {}, workers: { short: 'j' },
}

/** Reads the arguments after `test` in the way of Commander, which Playwright uses. */
function readArguments(args) {
  const files = [], options = {}
  const isOption = (arg) => /^-./.test(arg) && !/^-(\d+|\d*\.\d+)(e[+-]?\d+)?$/.test(arg)
  const set = (name, value) => { options[name] = optionsWithValue[name]?.many ? [...options[name] ?? [], value] : value }
  let many
  for (let rest = [...args]; rest.length;) {
    const arg = rest.shift()
    if (arg === '--') break
    if (!isOption(arg)) {
      if (many) set(many, arg)
      else files.push(arg)
      continue
    }
    many = undefined
    const [, long, joined] = /^--([^=]+)(?:=([^]*))?$/.exec(arg) ?? []
    const name = long ?? Object.keys(optionsWithValue).find((one) => optionsWithValue[one].short === arg[1]) ?? arg[1]
    const takes = optionsWithValue[name], after = long ? joined : arg.slice(2) || undefined
    if (!takes) {
      set(name, true)
      // Short switches can stand together, as in -xg.
      if (!long && after) rest.unshift('-' + after)
    } else if (after !== undefined) set(name, after)
    else {
      set(name, takes.optional && !(rest.length && !isOption(rest[0])) ? true : rest.shift())
      if (takes.many) many = name
    }
  }
  return { files, options }
}

/** The test files of each project, whose folder has its name. */
function testFiles() {
  return Object.fromEntries(['browser', 'desktop', 'timing'].map((name) => [name,
    readdirSync(join(__dirname, name), { recursive: true }).filter((file) => /\.(spec|test)\.[cm]?[jt]sx?$/i.test(file)).map((file) => join(__dirname, name, file))]))
}

/** Whether Playwright takes a file for this argument, which is a regular expression with an optional line. */
function matches(argument, file) {
  const pattern = /^(.*?):(\d+):?(\d+)?$/.exec(argument)?.[1] ?? argument
  const [, inside, flags] = /^\/(.*)\/([gi]*)$/.exec(pattern) ?? [, pattern, 'gi']
  try {
    return [file, file.replaceAll('\\', '/')].some((path) => new RegExp(inside, flags).test(path))
  } catch {
    return false // Playwright stops at it by itself.
  }
}

const within = (path, folder) => { const way = relative(folder, path); return !isAbsolute(way) && way.split(/[\\/]/)[0] !== '..' }

/** Whether these arguments run the whole project browser or desktop. */
function isFull(args, { e2e = __dirname, cwd = process.cwd(), files = testFiles(), timingLeft }) {
  const { files: named, options } = readArguments(args)
  const names = (options.project ?? ['*']).map((name) => new RegExp('^' + name.split('*').map((part) => part.replace(/[^\w]/g, '\\$&')).join('.*') + '$', 'i'))
  const chosen = Object.keys(files).filter((project) => names.some((name) => name.test(project)))
  const whole = chosen.filter((project) => project !== 'timing')
  const bringsAll = chosen.includes('timing') && !options['no-deps']
  if (!options.grep) {
    if (!named.length) return whole.length > 0 || bringsAll
    const asFolder = (project) => named.some((name) => [cwd, e2e].some((from) => within(join(e2e, project), resolve(from, name))))
    const byFiles = (project) => files[project].length > 1 && files[project].every((file) => named.some((name) => matches(name, file)))
    if (whole.some((project) => asFolder(project) || byFiles(project))) return true
  }
  // Playwright runs all of browser and desktop when at least one test of timing is left after the files, lines and titles.
  if (!bringsAll || (named.length && !files.timing.some((file) => named.some((name) => matches(name, file))))) return false
  return timingLeft([...['config', 'grep', 'grep-invert'].filter((name) => options[name]).map((name) => `--${name}=${options[name]}`), ...named])
}

/** Asks Playwright itself, because some titles are put together in code. Any answer but "none" counts as yes. */
function askPlaywright(cli, args) {
  const { status, stdout, stderr } = spawnSync(process.execPath, [cli, 'test', '--list', '--reporter=line', '--no-deps', '--project=timing', ...args],
    { encoding: 'utf8', timeout: 60_000, windowsHide: true })
  return !(status === 1 && /^Error: No tests found/m.test(stripVTControlCharacters(stdout + stderr)))
}

/** In a thread of its own, because the test setup blocks the main thread for minutes. */
function hold({ port, line }) {
  const server = createServer((socket) => {
    socket.on('error', () => {}).resume()
    socket.end(line)
  })
  server.on('error', (error) => parentPort.postMessage(error.code))
  try {
    server.listen(port, '127.0.0.1', () => parentPort.postMessage('listening'))
  } catch (error) {
    parentPort.postMessage(error.code)
  }
}
if (!isMainThread && workerData?.name === lockName) hold(workerData)

/** Listens on the port until this process ends, or gives the code of the error. */
async function listen(port, line) {
  const thread = new Worker(__filename, { workerData: { name: lockName, port, line }, execArgv: [] })
  const answer = await new Promise((done, failed) => thread.once('message', done).once('error', failed))
  if (answer === 'listening') thread.unref()
  else await thread.terminate()
  return answer
}

/** Who listens on the port: a full run, nobody or another program. */
function ask(port) {
  return new Promise((done) => {
    let text = ''
    const socket = connect({ port, host: '127.0.0.1' }).setEncoding('utf8')
    const finish = (answer) => {
      clearTimeout(timer)
      socket.destroy()
      done(answer)
    }
    const read = () => {
      try {
        const run = JSON.parse(text)
        if (run.name === lockName && run.folder && !isNaN(new Date(run.started)) && Number.isInteger(run.pid)) return finish({ run })
      } catch {}
      finish({})
    }
    const timer = setTimeout(finish, 5000, {})
    socket.on('data', (part) => {
      text += part
      if (text.includes('\n') || text.length > 10_000) read()
    })
    socket.on('end', read)
    socket.on('error', (error) => finish({ nobody: error.code === 'ECONNREFUSED' }))
  })
}

/** Stops the config. Playwright prints the error, and this text then stands alone in the terminal, without a stack. */
function refuse(text) {
  throw Object.assign(new Error(text), { [inspect.custom]: () => text })
}

function whoRuns({ folder, started, pid }) {
  const time = new Date(started), two = (number) => String(number).padStart(2, '0')
  return `Folder: ${folder}\nSince: ${time.getFullYear()}-${two(time.getMonth() + 1)}-${two(time.getDate())} ${two(time.getHours())}:${two(time.getMinutes())}\nProcess: ${pid}\n`
}

const foreign = (port, code) =>
  `Another program uses port ${port} on 127.0.0.1, so MattCut cannot tell whether a full test run is going. This run was not started.${code ? ` (${code})` : ''}`

async function take(port, line) {
  for (let tries = 1; ; tries++) {
    const answer = await listen(port, line)
    if (answer === 'listening') return
    if (answer !== 'EADDRINUSE') refuse(foreign(port, answer))
    const { run, nobody } = await ask(port)
    if (run) refuse(`A full MattCut test run is already going on this PC, so this one was not started.\n${whoRuns(run)}Start this run again when that one has ended.`)
    if (!nobody || tries === 3) refuse(foreign(port))
  }
}

/** The command that starts these arguments beside a full run. */
function lineFor(shell, port, name, args) {
  const inBash = shell === 'bash'
  const quote = (arg) => {
    if (/^[\w./:=-]*[\w./:=]$/.test(arg)) return arg
    if (inBash) return `'${arg.replaceAll("'", "'\\''")}'`
    // Windows PowerShell gives an argument to a program without marking the quotes in it.
    return `'${(arg && arg.replace(/(\\*)"/g, '$1$1\\"').replace(/(\s.*?)(\\+)$/s, '$1$2$2') || '""').replaceAll("'", "''")}'`
  }
  const set = inBash ? `E2E_PORT=${port} E2E_RUN=${name}` : `$env:E2E_PORT='${port}'; $env:E2E_RUN='${name}';`
  return [set, 'npx playwright test', ...args.map(quote)].join(' ')
}

async function firstFree(port, isTaken) {
  const isFree = (port) => new Promise((done) => {
    const server = createServer().once('error', () => done(false)).listen(port, '127.0.0.1', () => server.close(() => done(true)))
  })
  while (isTaken(port) || !await isFree(port)) port++
  return port
}

const same = (one, other) => one.toLowerCase() === other.toLowerCase()

async function checkBeside(run, env, args) {
  // Without a run name the results go to these two.
  const names = run.run ? [run.run] : ['artifacts', 'results']
  const isTaken = (name) => same(run.folder, root) && names.some((one) => same(one, name))
  if (env.E2E_PORT && env.E2E_RUN && Number(env.E2E_PORT) !== run.port && !isTaken(env.E2E_RUN)) return
  // The port in the name gives every smaller run its own, because the port of one that is going is not free.
  const port = await firstFree(4400, (port) => port === run.port || isTaken('beside-' + port)), name = 'beside-' + port
  refuse('A full MattCut test run is going on this PC, so a smaller run needs its own port and its own run name. It was not started.\n' +
    `${whoRuns(run)}It uses the build that is already in web/dist. Start it like this:\n` +
    `Bash: ${lineFor('bash', port, name, args)}\nPowerShell: ${lineFor('powershell', port, name, args)}`)
}

/**
 * Lets this run start, or throws. A full run then holds the port until its process ends.
 * Playwright loads the config again in its workers. It starts them without arguments, so only the main process has `test` here.
 */
async function oneFullRun(argv, env, port = lockPort) {
  if (argv[2] !== 'test') return
  const args = argv.slice(3), { options } = readArguments(args)
  if (options.list || options.help || options.h) return
  if (isFull(args, { timingLeft: (left) => askPlaywright(argv[1], left) }))
    return take(port, JSON.stringify({ name: lockName, folder: root, started: new Date(), pid: process.pid, run: env.E2E_RUN, port: Number(env.E2E_PORT || 4399) }) + '\n')
  const { run } = await ask(port)
  if (run) await checkBeside(run, env, args)
}

module.exports = { oneFullRun, isFull, testFiles, optionsWithValue, lineFor }
