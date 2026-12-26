const assert = require('node:assert/strict')
const { EventEmitter } = require('node:events')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const test = require('node:test')
const { Downloads, checkTarget, converse, handOver, letGo, partAge, place, readable } = require('../files.cjs')
const { strangeName } = require('./shells.cjs')

/** A folder whose name a shell could read as code. */
function folderFor(t) {
  const parent = fs.mkdtempSync(path.join(os.tmpdir(), 'mattcut-files-')), folder = path.join(parent, strangeName)
  fs.mkdirSync(folder)
  t.after(() => fs.rmSync(parent, { recursive: true, force: true }))
  return folder
}
const read = (file) => fs.readFileSync(file, 'utf8')
const parts = (folder) => fs.readdirSync(folder).filter((name) => name.endsWith('.mattcut-part'))
const failing = (code) => async () => { throw Object.assign(Error(code), { code }) }

/** The page of a window, as far as its debugger goes. */
function page({ tools = false, attached = false, refuses = false, fail } = {}) {
  const contents = { given: [], log: [], attached, isDestroyed: () => false, isDevToolsOpened: () => tools }
  contents.debugger = {
    isAttached: () => contents.attached,
    attach() {
      if (refuses) throw Error('Another debugger is attached.')
      contents.attached = true
      contents.log.push('attach')
    },
    detach() {
      contents.attached = false
      contents.log.push('detach')
    },
    async sendCommand(name, values) {
      await undefined
      fail?.(name, contents)
      if (name === 'DOM.getDocument') return { root: { nodeId: 1 } }
      if (name === 'DOM.querySelector') return { nodeId: values.selector === '#input' ? 7 : 0 }
      assert.deepEqual([name, values.nodeId], ['DOM.setFileInputFiles', 7])
      contents.given.push(values.files)
    },
  }
  return contents
}
/** A download as Electron gives it. `write` says what lands on the disk and how it ends. */
function download(url, write) {
  const item = Object.assign(new EventEmitter(), {
    getURL: () => url,
    setSavePath: (file) => { item.file = file },
    cancel() {
      if (item.over) return
      fs.rmSync(item.file, { force: true })
      item.finish('cancelled')
    },
    finish(state) {
      item.over = true
      item.emit('done', {}, state)
    },
  })
  item.start = () => write(item)
  return item
}
const event = () => ({ prevented: false, preventDefault() { this.prevented = true } })
/** Runs a command whose page asks these questions one after another, and gives the answers. */
async function asking(folder, questions, more = {}) {
  const answers = [], sent = [], left = [...questions]
  const call = async (message) => {
    sent.push(message)
    if (message.stop) return undefined
    if ('answer' in message) answers.push(message.answer)
    const next = left.shift()
    return typeof next === 'function' ? next() : next ?? { code: 0 }
  }
  const end = await converse({ call, contents: page(), downloads: new Downloads(), message: { words: ['x'] }, folder, ...more })
  return { answers, sent, end }
}

test('files are looked for from the folder of the command, and only good ones reach the page', async (t) => {
  const folder = folderFor(t), contents = page()
  fs.mkdirSync(path.join(folder, 'sub'))
  fs.writeFileSync(path.join(folder, 'sub', '中文 a.mp4'), 'a')
  const paths = ['sub/中文 a.mp4', 'none.mp4', 'sub', path.join(folder, 'sub', '中文 a.mp4'), 'sub/中文 a.mp4/b.mp4']
  const { answers: [answer] } = await asking(folder, [{ asks: 'read', paths, input: 'input' }], { contents })
  assert.deepEqual(answer, { found: ['file', 'missing', 'folder', 'file', 'missing'] })
  const file = path.join(folder, 'sub', '中文 a.mp4')
  assert.deepEqual([contents.given, contents.log, contents.attached], [[[file, file]], ['attach', 'detach'], false])
})

test('a file that does not open is told apart from one that is missing', async (t) => {
  const folder = folderFor(t), file = path.join(folder, 'a.mp4')
  fs.writeFileSync(file, 'a')
  t.mock.method(fs.promises, 'open', failing('EBUSY'))
  assert.deepEqual([await readable(file), await readable(file + '0')], ['unreadable', 'missing'])
})

test('without a good file nothing is attached', async (t) => {
  const contents = page({ tools: true })
  const { answers } = await asking(folderFor(t), [{ asks: 'read', paths: ['none'], input: 'input' }], { contents })
  assert.deepEqual([answers, contents.log], [[{ found: ['missing'] }], []])
})

test('developer tools keep files from being read, before and in the middle', async (t) => {
  const folder = folderFor(t), question = { asks: 'read', paths: ['a'], input: 'input' }
  fs.writeFileSync(path.join(folder, 'a'), 'a')
  const opened = page({ fail: (name, contents) => {
    if (name !== 'DOM.setFileInputFiles') return
    contents.attached = false
    throw Error('Detached.')
  } })
  for (const contents of [page({ tools: true }), page({ attached: true }), page({ refuses: true }), opened]) {
    const { attached } = contents, { answers } = await asking(folder, [question], { contents })
    assert.deepEqual([answers, contents.given, contents.attached], [[{ tools: true }], [], attached && contents.log.length === 0])
  }
})

test('the debugger is detached after an error, and pages get files one after another', async () => {
  const broken = page({ fail: () => { throw Error('No.') } })
  await assert.rejects(handOver(broken, 'input', ['a']), /No\./)
  assert.deepEqual([broken.attached, broken.log], [false, ['attach', 'detach']])
  const contents = page()
  assert.deepEqual(await Promise.all(['a', 'b', 'c'].map((file) => handOver(contents, 'input', [file]))), [true, true, true])
  assert.deepEqual([contents.given, contents.log], [[['a'], ['b'], ['c']], ['attach', 'detach', 'attach', 'detach', 'attach', 'detach']])
})

test('a page lets go of its files between the files it gets, and nothing comes of it when that fails', async () => {
  const asked = [], contents = page({ fail: (name) => { asked.push(name) } }), send = contents.debugger.sendCommand
  contents.debugger.sendCommand = async (name, values) => name === 'HeapProfiler.collectGarbage' ? void asked.push(name) : send(name, values)
  await Promise.all([handOver(contents, 'input', ['a']), letGo(contents), handOver(contents, 'input', ['b'])])
  assert.deepEqual([asked.indexOf('HeapProfiler.collectGarbage'), asked.length], [3, 7])
  assert.deepEqual([contents.given, contents.log], [[['a'], ['b']], ['attach', 'detach', 'attach', 'detach', 'attach', 'detach']])
  for (const other of [page({ tools: true }), page({ attached: true }), page({ refuses: true }), page({ fail: () => { throw Error('No.') } })]) {
    const { attached } = other
    await letGo(other)
    assert.equal(other.attached, attached)
  }
})

test('a target is refused before the work when it cannot be written', async (t) => {
  const folder = folderFor(t), at = (name) => path.join(folder, name)
  fs.writeFileSync(at('a.mp4'), 'a')
  fs.mkdirSync(at('b.mp4'))
  assert.deepEqual([
    await checkTarget(at('new.mp4')), await checkTarget(at('a.mp4')), await checkTarget(at('a.mp4'), true),
    await checkTarget(at('b.mp4')), await checkTarget(at('b.mp4'), true), await checkTarget(at('none/c.mp4')), await checkTarget(at('a.mp4/c.mp4')),
  ], [undefined, 'exists', undefined, 'folder', 'folder', 'no folder', 'no folder'])
  assert.equal(fs.existsSync(at('none')), false)
  const { answers } = await asking(folder, [{ asks: 'target', out: 'none/c.mp4' }, { asks: 'target', out: 'c.mp4' }])
  assert.deepEqual(answers, [{ path: at('none/c.mp4'), problem: 'no folder', folder: 'none' }, { path: at('c.mp4'), problem: undefined, folder: '.' }])
})

test('only part files older than a day are removed, and nothing else', async (t) => {
  const folder = folderFor(t), old = new Date(Date.now() - partAge - 60_000), young = new Date(Date.now() - partAge + 60_000)
  const names = ['a.mp4.abcdefgh.mattcut-part', 'b.mp4.abcdefg.mattcut-part', 'c.mp4.ABCDEFGH.mattcut-part', '.abcdefgh.mattcut-part', 'd.mp4.abcdefgh.mattcut-part.txt', 'e.mp4']
  for (const name of names) {
    fs.writeFileSync(path.join(folder, name), name)
    fs.utimesSync(path.join(folder, name), old, old)
  }
  const fresh = 'f.mp4.abcdefgh.mattcut-part', inside = 'g.mp4.abcdefgh.mattcut-part'
  fs.writeFileSync(path.join(folder, fresh), '')
  fs.utimesSync(path.join(folder, fresh), young, young)
  fs.mkdirSync(path.join(folder, inside))
  fs.utimesSync(path.join(folder, inside), old, old)
  await checkTarget(path.join(folder, 'new.mp4'))
  assert.deepEqual(fs.readdirSync(folder).sort(), [...names.slice(1), fresh, inside].sort())
})

test('a finished file gets its name, and never the place of another one unless it may', async (t) => {
  const folder = folderFor(t), file = path.join(folder, 'a.mp4'), part = file + '.abcdefgh.mattcut-part'
  // The second way is for disks without links.
  for (const link of [undefined, failing('EPERM'), failing('ENOTSUP'), failing('EISDIR'), failing('UNKNOWN')]) {
    fs.writeFileSync(part, 'new')
    assert.equal(await place(part, file, false, link), undefined)
    assert.deepEqual([read(file), fs.readdirSync(folder)], ['new', ['a.mp4']])
    fs.writeFileSync(file, 'old')
    fs.writeFileSync(part, 'new')
    assert.equal(await place(part, file, false, link), 'exists')
    assert.deepEqual([read(file), read(part)], ['old', 'new'])
    assert.equal(await place(part, file, true, link), undefined)
    assert.deepEqual([read(file), fs.readdirSync(folder)], ['new', ['a.mp4']])
    fs.unlinkSync(file)
  }
})

test('a file that appears during the work is not replaced', async (t) => {
  const folder = folderFor(t), file = path.join(folder, 'a.mp4'), downloads = new Downloads()
  const item = download('blob:1', () => {
    fs.writeFileSync(item.file, 'new')
    fs.writeFileSync(file, 'other')
    item.finish('completed')
  })
  const { answers } = await asking(folder, [{ asks: 'target', out: 'a.mp4' }, { asks: 'expect', url: 'blob:1', size: 3, out: 'a.mp4' }, () => {
    downloads.begin(event(), item)
    item.start()
    return { asks: 'saved' }
  }], { downloads })
  assert.deepEqual([answers[0].problem, answers[2].problem], [undefined, 'exists'])
  assert.deepEqual([read(file), fs.readdirSync(folder)], ['other', ['a.mp4']])
})

/** Saves a.mp4 over an existing file, with a download that ends as `write` says. */
async function saving(t, write, more = {}) {
  const folder = folderFor(t), downloads = new Downloads(), item = download('blob:1', write), begun = event()
  fs.writeFileSync(path.join(folder, 'a.mp4'), 'old')
  const { answers, sent } = await asking(folder, [{ asks: 'expect', url: 'blob:1', size: 3, out: 'a.mp4', overwrite: true }, () => {
    downloads.begin(begun, item)
    item.start()
    return { asks: 'saved' }
  }], { downloads, ...more })
  return { folder, item, answers, sent, begun, left: parts(folder), now: read(path.join(folder, 'a.mp4')) }
}

test('a download is written beside the target and then takes its name', async (t) => {
  const { folder, item, answers, begun, left, now } = await saving(t, (one) => {
    fs.writeFileSync(one.file, 'new')
    one.finish('completed')
  })
  assert.equal(path.dirname(item.file), folder)
  assert.match(path.basename(item.file), /^a\.mp4\.[a-z]{8}\.mattcut-part$/)
  assert.deepEqual([answers, begun.prevented, left, now], [[{}, { problem: undefined, free: undefined }], false, [], 'new'])
})

test('a failed or short write leaves the target as it was, and says how much is free', async (t) => {
  for (const [text, state] of [['ne', 'completed'], ['ne', 'interrupted'], [undefined, 'interrupted'], [undefined, 'completed']]) {
    const { answers, left, now } = await saving(t, (one) => {
      if (text) fs.writeFileSync(one.file, text)
      one.finish(state)
    })
    assert.deepEqual([answers[1].problem, left, now], ['unwritten', [], 'old'])
    assert.ok(answers[1].free > 0)
  }
})

test('a command that is stopped during the download leaves nothing, and the page hears of it', async (t) => {
  const stop = new AbortController()
  const { answers, sent, left, now } = await saving(t, (one) => {
    fs.writeFileSync(one.file, 'new')
    stop.abort()
  }, { signal: stop.signal })
  assert.deepEqual([answers[1].problem, left, now], ['unwritten', [], 'old'])
  assert.deepEqual(sent.filter(({ stop }) => stop), [{ job: sent[0].job, stop: true }])
})

test('a file that was complete when the command was stopped does not get its name', async (t) => {
  const stop = new AbortController()
  const { answers, left, now } = await saving(t, (one) => {
    fs.writeFileSync(one.file, 'new')
    one.finish('completed')
    stop.abort()
  }, { signal: stop.signal })
  assert.deepEqual([answers[1].problem, left, now], ['unwritten', [], 'old'])
})

test('a command that was stopped before it began is still told to the page, after its words', async (t) => {
  const { sent } = await asking(folderFor(t), [], { signal: AbortSignal.abort() })
  assert.deepEqual(sent.map(({ words, stop }) => [words, stop]), [[['x'], undefined], [undefined, true]])
})

test('when the page is gone, the part file goes too', async (t) => {
  const folder = folderFor(t), downloads = new Downloads(), item = download('blob:1', () => fs.writeFileSync(item.file, 'ne'))
  await assert.rejects(asking(folder, [{ asks: 'expect', url: 'blob:1', size: 3, out: 'a.mp4' }, () => {
    downloads.begin(event(), item)
    item.start()
    throw Error('The page is gone.')
  }], { downloads }), /gone/)
  assert.deepEqual(fs.readdirSync(folder), [])
  // The address is free again, and nobody is asked where to save what nobody announced.
  const late = event()
  downloads.begin(late, download('blob:1', () => {}))
  assert.equal(late.prevented, true)
})

test('progress goes to the client, and the end of the command comes back', async (t) => {
  const told = []
  const { answers, end, sent } = await asking(folderFor(t), [{ asks: 'progress', text: 'Export 10 %' }, { code: 3 }], { progress: (text) => told.push(text) })
  assert.deepEqual([told, answers, end], [['Export 10 %'], [{}], { code: 3 }])
  assert.deepEqual(new Set(sent.map(({ job }) => job)).size, 1)
})
