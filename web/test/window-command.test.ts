import assert from 'node:assert/strict'
import { test } from 'node:test'
import type { Answer } from '../src/commands/answering'
import { host } from '../src/commands/host'
import { carryOut } from '../src/commands/window'
import type { Port } from '../src/commands/port'
import { Kept } from '../src/owner'
import { pace } from '../src/pace'
import { Session } from '../src/session'
import { example } from './session-example'

const saves: number[] = [], state = { busy: false, full: false }
const session = new Session((_, revision) => (state.full ? Promise.reject(Error('No space.')) : Promise.resolve(void saves.push(revision))))
let open = async (id: string) => session.open({ ...example(), id })
const settled = () => new Promise((done) => setImmediate(done))
const send = (words: string[], more: { project?: string | null; last?: boolean; input?: string } = {}) => carryOut({ words, project: null, last: false, ...more })
const text = (answer: unknown) => { const { code, output, error } = answer as Answer; return [code, output || error] }

test('before the editor is there, or has a project, the window has none', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const asked = carryOut({ ask: true })
  t.mock.timers.tick(5000)
  assert.deepEqual(await asked, {})
  host.attach({ session, busy: () => state.busy, open: (id) => open(id), settle: () => {}, mayClose: async () => true })
  assert.deepEqual(await carryOut({ ask: true }), {})
})

test('the window says which project it has, and what could not be saved', async () => {
  session.open(example(), 3)
  assert.deepEqual(await carryOut({ ask: true, save: true }), { id: 'project-1', name: 'Example', unsaved: undefined })
  state.full = true
  session.rename('Other')
  assert.deepEqual(await carryOut({ ask: true, save: true }), { id: 'project-1', name: 'Other', unsaved: 'No space.' })
  assert.deepEqual(text(await send(['project', 'rename', 'Third', '--project', 'current'])), [5, 'Error: The change was made, but it could not be saved. No space.'])
  state.full = false
})

test('a command is one step and saved before the answer', async () => {
  session.open(example(), 3)
  assert.deepEqual(text(await send(['split', '--all', '--at', '1', '--project', 'x'], { project: 'project-1' }))[0], 0)
  assert.deepEqual([saves.at(-1), session.origin, session.canUndo], [4, 'command', true])
  await send(['undo', '--project', 'current'])
  assert.deepEqual([session.canUndo, session.project.segments.length], [false, 3])
  assert.equal((await send(['run', '-', '--project', 'current'], { input: btoa('[{"command":"split","all":true,"at":1}]') }) as Answer).code, 0)
  assert.equal(session.revision, 6)
})

test('after much was written a command waits, but not state and not a person', async () => {
  session.open(example(), 3)
  await session.saved()
  await pace.save(2e9, async () => {})
  const stop = new AbortController(), before = saves.length
  let ended = false
  const held = (carryOut({ words: ['project', 'rename', 'Held', '--project', 'current'], project: null, last: false }, { signal: stop.signal } as Port) as Promise<Answer>).finally(() => { ended = true })
  const { code, saved } = await send(['state', '--project', 'current']) as Answer
  // A save of a person is not one of the command.
  assert.deepEqual([code, saved], [0, undefined])
  session.rename('By hand')
  await session.saved()
  assert.deepEqual([session.project.name, saves.length, ended], ['By hand', before + 1, false])
  stop.abort()
  assert.notEqual((await held).code, 0)
  assert.equal(session.project.name, 'By hand')
  // The sum of this page stays for a moment, so the others begin after the pause.
  await pace.wait()
  assert.equal((await send(['project', 'rename', 'After', '--project', 'current']) as Answer).saved, true)
})

test('a command waits for a drag and for the waiting text, at most 5 seconds', async (t) => {
  session.open(example(), 3)
  session.startGesture()
  const waiting = send(['project', 'rename', 'New', '--project', 'current'])
  await settled()
  assert.equal(session.project.name, 'Example')
  session.endGesture()
  assert.equal((await waiting as Answer).code, 0)
  assert.equal(session.project.name, 'New')
  state.busy = true
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'] })
  const refused = send(['project', 'rename', 'Late', '--project', 'current'])
  for (let i = 0; i <= 250; i++) {
    await settled()
    t.mock.timers.tick(20)
  }
  assert.deepEqual(text(await refused), [4, 'Error: MattCut is busy in the window. Try again in a moment.'])
  state.busy = false
  assert.equal(session.project.name, 'New')
})

test('a command for a project that is not here any more goes back once', async (t) => {
  session.open(example())
  assert.equal(await send(['undo', '--project', 'x'], { project: 'other' }), undefined)
  assert.deepEqual(text(await send(['undo', '--project', 'x'], { project: 'other', last: true })), [4, 'Error: MattCut is busy in the window. Try again in a moment.'])
  // While the steps are read another project opens.
  const steps = '[{"command":"split","all":true,"at":1}]'
  t.mock.method(Blob.prototype, 'text', async () => {
    session.open({ ...example(), id: 'next' })
    return steps
  }, { times: 1 })
  assert.equal(await send(['run', '-', '--project', 'current'], { input: btoa(steps) }), undefined)
  assert.deepEqual([session.project.id, session.revision], ['next', 0])
})

test('project open waits up to 30 seconds for a window that is opening', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'] })
  const words = ['project', 'open', '--project', 'x']
  session.open(example())
  const wait = async (seconds: number) => {
    for (let time = 0; time < seconds * 1000; time += 20) {
      await settled()
      t.mock.timers.tick(20)
    }
  }
  state.busy = true
  const shown = carryOut({ words, show: 'large', notes: [] })
  await wait(20)
  session.open({ ...example(), id: 'large' })
  state.busy = false
  await wait(1)
  assert.deepEqual(text(await shown), [0, 'The project is open in the window.'])
  state.busy = true
  let answer: unknown
  void carryOut({ words, show: 'other', notes: [] }).then((one) => { answer = one })
  await wait(29.9)
  assert.equal(answer, undefined)
  await wait(0.2)
  await settled()
  assert.deepEqual(text(answer), [4, 'Error: MattCut is busy in the window. Try again in a moment.'])
  state.busy = false
  assert.equal(session.project.id, 'large')
})

test('project open opens it once and tells why it could not', async () => {
  session.open(example())
  const words = ['project', 'open', '--project', 'x'], show = (id: string) => carryOut({ words, show: id, notes: ['A note.'] })
  assert.deepEqual(text(await show('other')), [0, 'The project is open in the window.\nA note.'])
  const now = session.project
  assert.deepEqual([now.id, (await show('other') as Answer).code, session.project === now], ['other', 0, true])
  open = () => Promise.reject(new Kept('Still working.', 4))
  assert.deepEqual(text(await show('third')), [4, 'Error: Still working.'])
  assert.deepEqual(JSON.parse((await carryOut({ words: [...words, '--json'], show: 'other', notes: [] }) as Answer).output), {
    ok: true, command: 'project open', project: { id: 'other', name: 'Example' }, revision: 0, result: { changed: false, ids: [] }, notes: [],
  })
})

test('before a file is written the window saves only the project that is wanted, and not during a drag', async (t) => {
  session.open(example(), 3)
  await settled()
  const mine = { id: 'project-1', name: 'Example' }
  state.full = true
  session.rename('Example')
  assert.deepEqual(await carryOut({ ask: true, save: true, project: 'other' }), mine)
  for (const project of [null, 'project-1']) assert.deepEqual(await carryOut({ ask: true, save: true, project }), { ...mine, unsaved: 'No space.' })
  state.full = false
  assert.deepEqual(await carryOut({ ask: true, save: true, project: null }), { ...mine, unsaved: undefined })
  session.startGesture()
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'] })
  const asked = carryOut({ ask: true, save: true, project: null })
  for (let i = 0; i <= 250; i++) {
    await settled()
    t.mock.timers.tick(20)
  }
  assert.deepEqual(await asked, { ...mine, busy: true })
  session.endGesture()
})
