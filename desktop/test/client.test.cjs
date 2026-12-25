const assert = require('node:assert/strict')
const fs = require('node:fs')
const { createServer } = require('node:net')
const os = require('node:os')
const path = require('node:path')
const { Readable, Writable } = require('node:stream')
const test = require('node:test')
const { carryOut, isClient, launch, printer, profileFor, quoteWord, readInput, splitLine, startOf, wordsOf } = require('../client.cjs')
const { channelFile, openChannel } = require('../commands.cjs')
const { awkward } = require('./shells.cjs')

const notStarted = 'Error: MattCut could not start.\nOpen MattCut yourself and try the command again.'
const wait = { limit: 400, again: 100, look: 10 }
function folder(t) {
  const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'mattcut-client-'))
  t.after(() => fs.rmSync(profile, { recursive: true, force: true }))
  return profile
}
async function mattcut(t, profile, { version = '1.0.0', page = ({ words }) => ({ code: 0, output: words.join(' '), error: '' }) } = {}) {
  const channel = await openChannel({ profile, version, runPage: async (...given) => page(...given), closePage() {}, hasWindow: () => false, stays: () => false, quit() {} })
  t.after(channel.close)
  return channel
}
const command = (profile, more = {}) =>
  carryOut({ words: ['help'], folder: '', input: '', profile, version: '1.0.0', start: () => assert.fail('started a MattCut'), progress() {}, wait, ...more })

test('--cli counts only before the words of the command', () => {
  assert.equal(isClient(['electron', 'desktop', '--cli', '--', 'help']), true)
  assert.equal(isClient(['MattCut', '--cli']), true)
  assert.equal(isClient(['electron', 'desktop']), false)
  assert.equal(isClient(['electron', 'desktop', '--', '--cli']), false)
})

test('the words are those behind --, or those of the line that mattcut.cmd hands over', () => {
  assert.deepEqual(wordsOf(['electron', 'desktop', '--cli', '--', 'help', '--', 'x']), ['help', '--', 'x'])
  assert.deepEqual(wordsOf(['electron', 'desktop', '--cli']), [])
  assert.deepEqual(wordsOf(['electron', 'desktop', '--cli', '--'], ' help "a & b""'), ['help', 'a & b'])
  assert.deepEqual(wordsOf(['electron', 'desktop', '--cli', '--'], '"'), [])
})

test('a line is split as Windows programs do it', () => {
  for (const [line, words] of [
    ['', []], ['  a \t b ', ['a', 'b']], ['"" a', ['', 'a']], ['"a b"c d', ['a bc', 'd']], ['a\\b c:\\', ['a\\b', 'c:\\']], ['"a b\\\\" c', ['a b\\', 'c']],
    ['\\"a\\" b', ['"a"', 'b']], ['"a\\"b c"', ['a"b c']], ['a\\\\\\"b', ['a\\"b']], ['"a""b" c', ['a"b', 'c']], ['"a\nb" c', ['a\nb', 'c']], ['中文 "😀 é"', ['中文', '😀 é']],
  ]) assert.deepEqual(splitLine(line), words, line)
})

test('a quoted word is split into the same word', () => {
  const words = ['', 'plain', ...awkward, 'a\\\\"b', '"', '\\', '--user-data-dir=C:\\Users\\中文 [1] "x"\\']
  assert.deepEqual(splitLine(words.map(quoteWord).join(' ')), words)
})

test('a packaged app ignores MATTCUT_PROFILE, and the project folder never uses the usual profile', () => {
  const given = { appData: path.resolve('data'), usual: path.resolve('data/MattCut') }
  assert.equal(profileFor({ ...given, packaged: true, chosen: path.resolve('other') }), given.usual)
  assert.equal(profileFor({ ...given, packaged: true }), given.usual)
  assert.equal(profileFor({ ...given, packaged: false }), path.resolve('data/MattCut Dev'))
  assert.equal(profileFor({ ...given, packaged: false, chosen: '' }), path.resolve('data/MattCut Dev'))
  assert.equal(profileFor({ ...given, packaged: false, chosen: 'other' }), path.resolve('other'))
})

test('standard input keeps every byte, and more than the limit is refused', async () => {
  const bytes = Buffer.from([0, 255, 10, 228])
  assert.equal(await readInput(Readable.from([bytes, bytes]), 8), Buffer.concat([bytes, bytes]).toString('base64'))
  assert.equal(await readInput(Readable.from([bytes, bytes]), 7), undefined)
  assert.equal(await readInput(Readable.from([])), '')
})

test('standard input that cannot be read is empty, and one that breaks off is an error', async () => {
  const broken = (...chunks) => Readable.from((async function* () {
    yield* chunks
    throw Error('Made up.')
  })())
  assert.equal(await readInput(broken()), '')
  await assert.rejects(readInput(broken(Buffer.from('x'))), /Made up/)
})

test('a command gets its progress and its answer from the running MattCut', async (t) => {
  const profile = folder(t), seen = []
  await mattcut(t, profile, { page(message, progress) {
    seen.push(message)
    progress('Export 10 %')
    return { code: 3, output: '中\n文', error: 'no' }
  } })
  const steps = []
  assert.deepEqual(await command(profile, { words: ['a b', '"'], folder: 'C:/x', input: 'eA==', progress: (text) => steps.push(text) }), { code: 3, output: '中\n文', error: 'no' })
  assert.deepEqual(steps, ['Export 10 %'])
  assert.deepEqual(seen, [{ words: ['a b', '"'], folder: 'C:/x', input: 'eA==', window: false, busy: false }])
})

test('without a running MattCut one is started, again after a while, also when an old channel file is there', async (t) => {
  const profile = folder(t), dead = 2 ** 30
  for (const left of ['', '{', JSON.stringify({ name: 'nowhere', key: 'x', pid: process.pid, version: '0.9.0' }), JSON.stringify({ name: 'nowhere', key: 'x', pid: dead, version: '1.0.0' })]) {
    fs.writeFileSync(channelFile(profile), left)
    let starts = 0, channel
    const start = () => {
      // The first one meets an old MattCut that is still closing.
      if (++starts === 2) channel = mattcut(t, profile)
    }
    assert.equal((await command(profile, { start })).output, 'help', left)
    assert.equal(starts, 2)
    ;(await channel).close()
  }
})

test('two commands at once start what they need and both get their answer', async (t) => {
  const profile = folder(t)
  let channel
  const start = () => { channel ??= mattcut(t, profile) }
  const both = await Promise.all(['one', 'two'].map((word) => command(profile, { words: [word], start })))
  assert.deepEqual(both.map(({ output }) => output), ['one', 'two'])
})

test('the name of a MattCut that ended is not used, even when another program waits there', async (t) => {
  const profile = folder(t), id = 'mattcut-test-' + process.pid
  const name = process.platform === 'win32' ? '\\\\.\\pipe\\' + id : path.join(profile, id)
  let calls = 0
  const other = createServer(() => calls++).listen(name)
  t.after(() => other.close())
  fs.writeFileSync(channelFile(profile), JSON.stringify({ name, key: 'x', pid: 2 ** 30, version: '1.0.0' }))
  assert.equal((await command(profile, { start() {} })).code, 6)
  assert.equal(calls, 0)
})

test('a MattCut that does not start gives code 6', async (t) => {
  const profile = folder(t)
  let starts = 0
  assert.deepEqual(await command(profile, { start: () => starts++ }), { code: 6, output: '', error: notStarted })
  assert.ok(starts >= 2 && starts <= 5, String(starts))
  const { output, error } = await command(profile, { words: ['state', '--json'], start() {} })
  assert.deepEqual(JSON.parse(output), { ok: false, code: 6, message: 'MattCut could not start.', hint: 'Open MattCut yourself and try the command again.' })
  assert.equal(error, notStarted)
})

test('a failed start is answered at once', async (t) => {
  const began = Date.now()
  let starts = 0
  const start = (broken) => {
    starts++
    setTimeout(broken, 20)
  }
  assert.deepEqual(await command(folder(t), { start, wait: { ...wait, limit: 30_000, again: 2000 } }), { code: 6, output: '', error: notStarted })
  assert.ok(Date.now() - began < 1000)
  assert.equal(starts, 1)
})

test('a MattCut that appears in the moment of a failed start gets the command', async (t) => {
  const profile = folder(t)
  const start = (broken) => void mattcut(t, profile).then(broken)
  assert.equal((await command(profile, { start })).output, 'help')
})

test('a program that cannot be started is a failed start', async () => {
  let limit
  const late = new Promise((_, failed) => { limit = setTimeout(() => failed(Error('Nothing was said.')), 20_000) })
  await Promise.race([new Promise((broken) => launch(path.join(os.tmpdir(), 'no-mattcut-here.exe'), ['a b'], process.env, broken)), late])
  clearTimeout(limit)
})

test('the start on Windows shows no window, reads no profile and takes the names from outside its code', { skip: process.platform !== 'win32' }, () => {
  const program = path.join(os.tmpdir(), "a b'中$(exit 9)`&;c.exe"), words = ["x'$(exit 9)`&;c", '--hidden']
  const [shell, given, { windowsHide, detached, stdio, env }] = startOf(program, words, { A: '1' }, true)
  assert.match(shell, /powershell\.exe$/)
  assert.deepEqual(given.slice(0, 3), ['-NoProfile', '-NonInteractive', '-Command'])
  assert.equal(given.length, 4)
  assert.doesNotMatch(given[3], /exit|中/)
  assert.deepEqual([windowsHide, detached, stdio, env.A, env.MATTCUT_START, splitLine(env.MATTCUT_START_WORDS)], [true, undefined, 'ignore', '1', program, words])
})

test('elsewhere the program is started directly and outlives the terminal', () => {
  const [program, words, { detached, stdio }] = startOf('/x/MattCut', ['--hidden'], {}, false)
  assert.deepEqual([program, words, detached, stdio], ['/x/MattCut', ['--hidden'], true, 'ignore'])
})

test('a MattCut of another version gets no command', async (t) => {
  const profile = folder(t)
  await mattcut(t, profile, { version: '1.1.0', page: () => assert.fail('got the command') })
  assert.deepEqual(await command(profile), { code: 6, output: '', error: 'Error: MattCut 1.1.0 is running, but this command belongs to 1.0.0.\nClose MattCut and try again.' })
})

test('a channel that closes before the answer gives code 4, and the command is not sent again', async (t) => {
  const profile = folder(t)
  let calls = 0
  await mattcut(t, profile, { page() {
    calls++
    throw Error('gone')
  } })
  const { code, output, error } = await command(profile, { words: ['undo', '--json'] })
  assert.deepEqual([code, error, calls], [4, 'Error: MattCut closed before it answered.\nRead state to see whether the change was made.', 1])
  assert.deepEqual(JSON.parse(output), { ok: false, code: 4, message: 'MattCut closed before it answered.', hint: 'Read state to see whether the change was made.' })
})

test('quit does not start MattCut', async (t) => {
  const profile = folder(t)
  assert.deepEqual(await command(profile, { words: ['quit'] }), { code: 0, output: 'MattCut was not running.', error: '' })
  const { code, output, error } = await command(profile, { words: ['quit', '--json'] })
  assert.deepEqual([code, JSON.parse(output), error], [0, { ok: true, command: 'quit', closed: false }, ''])
})

test('quit with other words goes to the page like every command', async (t) => {
  for (const words of [['quit', 'now'], ['quit', '--', '--json'], ['quit now'], ['quit --json']]) {
    const profile = folder(t)
    let starts = 0
    const start = () => {
      if (!starts++) void mattcut(t, profile, { page: (message) => ({ code: 2, output: JSON.stringify(message.words), error: 'no' }) })
    }
    assert.deepEqual(await command(profile, { words, start }), { code: 2, output: JSON.stringify(words), error: 'no' })
    assert.equal(starts, 1)
  }
})

test('everything printed is out before the client ends, also to a slow reader', async () => {
  const got = []
  const slow = printer(new Writable({ highWaterMark: 1, write(chunk, _, done) {
    setTimeout(() => {
      got.push(String(chunk))
      done()
    }, 20)
  } }))
  for (let i = 1; i <= 12; i++) slow.print(`Export ${i} %`)
  slow.print('')
  assert.deepEqual(got, [])
  await slow.written()
  assert.deepEqual(got, Array.from({ length: 12 }, (_, i) => `Export ${i + 1} %\n`))
})

test('a reader that closes early does not keep the client', async () => {
  const closed = printer(new Writable({ write(_, __, done) { done(Error('EPIPE')) } }))
  closed.print('one')
  closed.print('two')
  await closed.written()
  closed.print('three')
  await closed.written()
})

test('no key appears in an answer', async (t) => {
  const profile = folder(t)
  await mattcut(t, profile, { page: (message) => ({ code: 0, output: JSON.stringify(message), error: '' }) })
  const { key } = JSON.parse(fs.readFileSync(channelFile(profile), 'utf8'))
  assert.doesNotMatch(JSON.stringify(await command(profile)), new RegExp(key))
})
