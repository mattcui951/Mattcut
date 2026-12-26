const assert = require('node:assert/strict')
const { once } = require('node:events')
const fs = require('node:fs')
const { connect } = require('node:net')
const os = require('node:os')
const path = require('node:path')
const test = require('node:test')
const { openChannel, channelFile, idleTime, lineTime, messageLimit } = require('../commands.cjs')

/** A MattCut without Electron. `page` answers instead of the hidden page. */
async function running(t, page = ({ words }) => ({ code: 0, output: words.join(' '), error: '' })) {
  const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'mattcut-channel-'))
  const app = { window: false, stays: false, quits: 0, closed: 0, messages: [], profile, inWindow: [], shown: [], editor: () => undefined, tidy: () => {} }
  app.channel = await openChannel({
    profile, version: '1.0.0',
    runPage: async (message, progress, more) => {
      app.messages.push(message)
      return page(message, progress, more)
    },
    runWindow: async (message, progress, more) => {
      app.inWindow.push(message)
      return app.editor(message, progress, more)
    },
    showWindow: async (project) => {
      app.window = true
      app.shown.push(project)
    },
    tidyPage: async () => app.tidy('page'), tidyWindow: async () => app.tidy('window'), closePage: () => app.closed++, hasWindow: () => app.window, stays: () => app.stays, quit: () => app.quits++,
  })
  app.saved = JSON.parse(fs.readFileSync(channelFile(profile), 'utf8'))
  t.after(() => {
    app.channel.close()
    fs.rmSync(profile, { recursive: true, force: true })
  })
  return app
}
/** Sends raw text and gives everything that comes back until the connection is closed. */
async function send(app, text, { end = false } = {}) {
  const socket = connect(app.saved.name)
  let back = ''
  socket.on('error', () => {}).on('data', (chunk) => { back += chunk })
  await once(socket, 'connect')
  if (end) socket.end(text)
  else socket.write(text)
  await once(socket, 'close')
  return back
}
const message = (app, more = {}) => JSON.stringify({ key: app.saved.key, version: '1.0.0', words: ['help'], folder: 'C:/x', input: '', ...more }) + '\n'
const until = async (done) => {
  while (!done()) await new Promise((next) => setImmediate(next))
}

test('the channel file has the name, the key, the process and the version', async (t) => {
  const first = await running(t), second = await running(t)
  assert.deepEqual(Object.keys(first.saved), ['name', 'key', 'pid', 'version'])
  assert.match(first.saved.key, /^[0-9a-f]{64}$/)
  assert.deepEqual([first.saved.pid, first.saved.version], [process.pid, '1.0.0'])
  assert.notEqual(first.saved.name, second.saved.name)
  assert.notEqual(first.saved.key, second.saved.key)
  if (process.platform !== 'win32') assert.equal(fs.statSync(channelFile(first.profile)).mode & 0o777, 0o600)
  assert.deepEqual(fs.readdirSync(first.profile), ['command-channel.json'])
  first.channel.close()
  assert.deepEqual(fs.readdirSync(first.profile), [])
})

test('with the right key a command is carried out, and the key stays out of it', async (t) => {
  const app = await running(t, (_, progress) => {
    progress('Export 10 %')
    return { code: 3, output: 'out 中文', error: 'no' }
  })
  const lines = (await send(app, message(app))).trimEnd().split('\n').map((line) => JSON.parse(line))
  assert.deepEqual(lines, [{ progress: 'Export 10 %' }, { code: 3, output: 'out 中文', error: 'no' }])
  assert.deepEqual(app.messages, [{ words: ['help'], folder: 'C:/x', input: '', window: false, busy: false }])
})

test('without the right key, or with a broken message, the connection is closed without an answer', async (t) => {
  const app = await running(t), { key } = app.saved
  for (const wrong of ['0'.repeat(64), key.slice(1), key + '0', '', 7, null, undefined, [key], { length: 64 }])
    assert.equal(await send(app, message(app, { key: wrong })), '', String(wrong))
  for (const text of ['\n', 'null\n', '[]\n', '{\n', key + '\n', `{"key":"${key}"\n`, '\0\xff\n']) assert.equal(await send(app, text), '', text)
  assert.deepEqual(app.messages, [])
})

test('half a message is not carried out', async (t) => {
  const app = await running(t)
  assert.equal(await send(app, message(app).slice(0, -1), { end: true }), '')
  assert.equal(await send(app, '', { end: true }), '')
  assert.deepEqual(app.messages, [])
  assert.equal(JSON.parse(await send(app, message(app))).code, 0)
})

test('a message in pieces is carried out once, and only the first one of a connection', async (t) => {
  const app = await running(t), socket = connect(app.saved.name), text = Buffer.from(message(app, { words: ['中文'] }) + message(app)), at = text.indexOf('中') + 1
  let back = ''
  socket.on('data', (chunk) => { back += chunk })
  socket.write(text.subarray(0, at), () => setImmediate(() => socket.write(text.subarray(at))))
  await once(socket, 'close')
  assert.equal(JSON.parse(back).output, '中文')
  assert.equal(app.messages.length, 1)
})

test('a message of more than 30 MB closes the connection', async (t) => {
  const app = await running(t)
  const fits = message(app), more = messageLimit - Buffer.byteLength(fits) + 1
  assert.equal(JSON.parse(await send(app, message(app, { input: 'x'.repeat(more) }))).code, 0)
  assert.equal(await send(app, message(app, { input: 'x'.repeat(more + 1) })), '')
  assert.equal(await send(app, 'x'.repeat(messageLimit + 1)), '')
  assert.equal(app.messages.length, 1)
})

test('two clients at the same time get their own answers', async (t) => {
  const waiting = []
  const app = await running(t, ({ words }) => new Promise((done) => waiting.push(() => done({ code: 0, output: words[0], error: '' }))))
  const both = [send(app, message(app, { words: ['one'] })), send(app, message(app, { words: ['two'] }))]
  await until(() => waiting.length === 2)
  waiting.reverse().forEach((go) => go())
  assert.deepEqual((await Promise.all(both)).map((line) => JSON.parse(line).output), ['one', 'two'])
  assert.deepEqual(app.messages.map(({ busy }) => busy), [false, true])
})

test('a page that is gone gives no answer, and the next command gets a new one', async (t) => {
  let gone = true
  const app = await running(t, () => {
    if (gone) throw Error('gone')
    return { code: 0, output: '', error: '' }
  })
  assert.equal(await send(app, message(app)), '')
  assert.equal(app.closed, 1)
  gone = false
  assert.equal(JSON.parse(await send(app, message(app))).code, 0)
})

test('after a save in the page or the window the page is tidied, which only the next command waits for', async (t) => {
  const app = await running(t, ({ words: [word] }) => word === 'window' ? { inWindow: null } : { code: 0, output: word, error: '', ...(word === 'save' && { saved: true }) })
  app.window = true
  app.editor = () => ({ code: 0, output: 'done', error: '', saved: true })
  const ends = []
  app.tidy = (what) => new Promise((done) => ends.push([what, done]))
  const say = (word) => send(app, message(app, { words: [word] })).then(JSON.parse)
  assert.deepEqual(await say('read'), { code: 0, output: 'read', error: '' })
  assert.equal(ends.length, 0)
  for (const [word, output, what] of [['save', 'save', ['page']], ['window', 'done', ['page', 'window']]]) {
    assert.deepEqual(await say(word), { code: 0, output, error: '' })
    const before = app.messages.length, next = say('read')
    await new Promise((done) => setTimeout(done, 50))
    assert.equal(app.messages.length, before)
    assert.deepEqual(ends.map(([one]) => one), what)
    for (const [, done] of ends.splice(0)) done()
    assert.equal((await next).output, 'read')
  }
})

test('a client that leaves does not stop MattCut', async (t) => {
  let finish
  const app = await running(t, () => new Promise((done) => { finish = () => done({ code: 0, output: '', error: '' }) }))
  const socket = connect(app.saved.name)
  socket.write(message(app))
  await until(() => finish)
  socket.destroy()
  await once(socket, 'close')
  finish()
  const next = send(app, message(app, { words: ['next'] }))
  await until(() => app.messages.length === 2)
  finish()
  assert.equal(JSON.parse(await next).code, 0)
  await until(() => app.messages.length === 2)
})

test('quit ends MattCut after its answer, and not when a window opened meanwhile', async (t) => {
  let app
  app = await running(t, ({ window }) => {
    if (!window && app.opens) app.window = true
    return window ? { code: 4, output: '', error: 'open' } : { code: 0, output: 'bye', error: '', quit: true }
  })
  app.opens = true
  assert.deepEqual(JSON.parse(await send(app, message(app))), { code: 4, output: '', error: 'open' })
  assert.deepEqual([app.quits, fs.existsSync(channelFile(app.profile))], [0, true])
  Object.assign(app, { opens: false, window: false })
  assert.deepEqual(JSON.parse(await send(app, message(app))), { code: 0, output: 'bye', error: '' })
  await until(() => app.quits)
  assert.deepEqual([app.quits, fs.existsSync(channelFile(app.profile))], [1, false])
})

test('after 10 minutes without a command the hidden page closes, and without a window MattCut ends', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  let finish
  const app = await running(t, () => new Promise((done) => { finish = () => done({ code: 0, output: '', error: '' }) }))
  t.mock.timers.tick(idleTime - 1)
  assert.deepEqual([app.closed, app.quits], [0, 0])
  // The time starts again after a command, and does not run during one.
  const sent = send(app, message(app))
  await until(() => finish)
  t.mock.timers.tick(idleTime * 2)
  assert.deepEqual([app.closed, app.quits], [0, 0])
  finish()
  await sent
  await new Promise((next) => setImmediate(next))
  t.mock.timers.tick(idleTime - 1)
  assert.deepEqual([app.closed, app.quits], [0, 0])
  t.mock.timers.tick(1)
  assert.deepEqual([app.closed, app.quits], [1, 1])
})

test('with a window, or on macOS after one was closed, only the hidden page closes after 10 minutes', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  for (const state of [{ window: true }, { stays: true }]) {
    const app = await running(t)
    Object.assign(app, state)
    t.mock.timers.tick(idleTime)
    assert.deepEqual([app.closed, app.quits], [1, 0])
  }
})

test('quit also ends a MattCut that stays without a window', async (t) => {
  const app = await running(t, () => ({ code: 0, output: '', error: '', quit: true }))
  app.stays = true
  await send(app, message(app))
  await until(() => app.quits)
  assert.equal(app.quits, 1)
})

test('a connection without a complete line is closed after 30 seconds, whatever arrives', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const app = await running(t)
  assert.equal(lineTime, 30_000)
  for (const byte of ['', 'x']) {
    const socket = connect(app.saved.name)
    let back = '', closed = false
    socket.on('error', () => {}).on('data', (chunk) => { back += chunk }).once('close', () => { closed = true })
    await once(socket, 'connect')
    // Another connection that is answered shows that the server has seen this one too.
    const seen = () => send(app, message(app))
    await seen()
    for (let second = 0; second < 29; second++) {
      if (byte) await new Promise((sent) => socket.write(byte, sent))
      await seen()
      t.mock.timers.tick(1000)
    }
    t.mock.timers.tick(999)
    await seen()
    assert.equal(closed, false)
    t.mock.timers.tick(1)
    await until(() => closed)
    assert.equal(back, '')
  }
})

test('a command that runs longer than 30 seconds is not cut off', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  let finish
  const app = await running(t, () => new Promise((done) => { finish = () => done({ code: 0, output: 'done', error: '' }) }))
  const sent = send(app, message(app))
  await until(() => finish)
  t.mock.timers.tick(lineTime * 3)
  finish()
  assert.equal(JSON.parse(await sent).output, 'done')
})

test('when the window closes, MattCut goes on until the running command is done', async (t) => {
  let finish
  const app = await running(t, () => new Promise((done) => { finish = () => done({ code: 0, output: 'done', error: '' }) }))
  app.channel.windowClosed()
  assert.equal(app.closed, 1, 'without a command the hidden page closes at once')
  for (const reopened of [true, false]) {
    finish = undefined
    const sent = send(app, message(app))
    await until(() => finish)
    app.window = false
    app.channel.windowClosed()
    assert.equal(app.closed, 1)
    app.window = reopened
    finish()
    assert.equal(JSON.parse(await sent).output, 'done')
    await new Promise((next) => setImmediate(next))
    assert.equal(app.closed, reopened ? 1 : 2)
  }
})

const yes = { code: 0, output: 'yes', error: '' }

test('a command for the project in the window is carried out there', async (t) => {
  const app = await running(t, ({ open }) => (open ? { inWindow: open.id } : { ask: true, save: true }))
  app.window = true
  app.editor = (message) => (message.ask ? { id: 'a', name: 'A' } : yes)
  assert.deepEqual(JSON.parse(await send(app, message(app, { input: 'eA==' }))), yes)
  assert.deepEqual(app.messages.map(({ open }) => open), [undefined, { id: 'a', name: 'A' }])
  assert.deepEqual(app.inWindow, [{ ask: true, save: true }, { words: ['help'], input: 'eA==', project: 'a', last: false }])
})

test('when the window has another project by then, the command looks for its own once more', async (t) => {
  const app = await running(t, ({ open }) => (open ? { inWindow: 'a' } : { ask: true }))
  app.window = true
  app.editor = (message) => (message.ask ? {} : message.last ? { ...yes, output: 'busy' } : undefined)
  assert.equal(JSON.parse(await send(app, message(app))).output, 'busy')
  assert.deepEqual(app.inWindow.map(({ ask, last }) => ask ?? last), [true, false, true, true])
})

test('when the window closes before it gets the command, the hidden page carries it out', async (t) => {
  const app = await running(t, ({ window }) => (window ? { inWindow: 'a' } : yes))
  app.window = true
  app.editor = () => { app.window = false }
  assert.deepEqual(JSON.parse(await send(app, message(app))), yes)
  Object.assign(app, { window: true, editor: () => { throw Error('gone') } })
  assert.equal(await send(app, message(app)), '', 'whether the window did it is not known')
  assert.equal(app.closed, 0, 'the hidden page has nothing to do with it')
})

test('a window that closes while it is asked has no project', async (t) => {
  const app = await running(t, ({ open }) => (open ? { ...yes, output: JSON.stringify(open) } : { ask: true }))
  Object.assign(app, { window: true, editor: () => { throw Error('gone') } })
  assert.equal(JSON.parse(await send(app, message(app))).output, '{}')
})

test('only a command that asks for it shows the window', async (t) => {
  const app = await running(t, ({ words: [word] }) => (word === 'open' ? { show: 'b', notes: ['n'] } : yes))
  app.editor = () => yes
  await send(app, message(app))
  assert.deepEqual([app.shown, app.inWindow], [[], []])
  assert.deepEqual(JSON.parse(await send(app, message(app, { words: ['open'] }))), yes)
  assert.deepEqual([app.shown, app.inWindow], [['b'], [{ words: ['open'], show: 'b', notes: ['n'] }]])
})

test('a command hears that its client has left, in the page and in the window, and gets its folder', async (t) => {
  for (const inWindow of [false, true]) {
    let more
    const work = (_, progress, given) => new Promise((done) => {
      more = given
      progress('Export 10 %')
      given.signal.addEventListener('abort', () => done(yes))
    })
    const app = await running(t, inWindow ? () => ({ inWindow: 'a' }) : work)
    Object.assign(app, { window: inWindow, editor: work })
    const socket = connect(app.saved.name)
    socket.write(message(app))
    const [line] = await once(socket, 'data')
    assert.deepEqual([JSON.parse(line), more.folder, more.signal.aborted], [{ progress: 'Export 10 %' }, 'C:/x', false])
    socket.destroy()
    await until(() => more.signal.aborted)
    assert.equal(app.closed, 0)
  }
})
