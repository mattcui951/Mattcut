import assert from 'node:assert/strict'
import { test } from 'node:test'
import { find } from '../src/commands'
import type { Answer } from '../src/commands/answering'
import { parse } from '../src/commands/cli'
import { libraryCommands } from '../src/commands/library'
import { carryOut, type Message, type Step } from '../src/commands/page'
import { Sessions } from '../src/commands/sessions'
import { Desk } from '../src/desk'
import { Kept, Owner } from '../src/owner'
import { Session } from '../src/session'
import { browser, settled } from './made-up-locks'
import { madeUpStore } from './made-up-store'
import { example } from './session-example'

/** The hidden page and the window of one MattCut, with projects a, b, c and d. */
function mattcut() {
  const store = madeUpStore(), pages = browser()
  for (const id of ['d', 'c', 'b', 'a']) store.put({ ...example(), id: id.repeat(8), name: 'Project ' + id }, { revision: 5 })
  const sessions = new Sessions(store, (asked) => new Owner(asked, pages.channel(), pages.locks))
  const window = new Session(store.saveProject), said: (string | undefined)[] = []
  const desk = new Desk(window, (text) => said.push(text), pages.channel(), pages.locks)
  const say = (words: string[], more: Partial<Message> = {}) => carryOut({ words, window: false, busy: false, ...more }, sessions)
  return {
    store, pages, sessions, window, desk, said, say,
    async run(...words: string[]) {
      const answer = await say([...words, '--json'])
      assert.ok('code' in answer, JSON.stringify(answer))
      return { code: answer.code, ...JSON.parse(answer.output) }
    },
    /** As the interface opens a project. */
    async show(id: string) {
      const draft = await desk.read(id, store.restore)
      await desk.open(draft.project.id, () => window.open(draft.project, draft.revision))
    },
  }
}
const [a, b, c, d] = ['a', 'b', 'c', 'd'].map((letter) => letter.repeat(8))
const steps = (list: object[]) => btoa(JSON.stringify(list))
const failed = (answer: Answer | Step) => ('code' in answer ? [answer.code, answer.error] : answer)

test('the commands for projects read as the others, and none of them can be a step', () => {
  for (const { name, about, details = [], examples, parameters } of libraryCommands) {
    for (const text of [about, ...details, ...parameters.map((one) => one.about)]) assert.match(text, /^[A-Z].*\.$/)
    for (const example of examples) assert.equal(parse([...example.matchAll(/"([^"]*)"|(\S+)/g)].slice(1).map(([, quoted, plain]) => quoted ?? plain)).command, name)
    assert.throws(() => find(name))
  }
})

test('projects lists the newest first, as text and as an object', async () => {
  const { say, run, store } = mattcut()
  store.records.get(b)!.project.name = 'Two\nlines\t!'
  store.records.get(c)!.project.name = ''
  await store.deleteProject(d)
  const at = new Date(store.records.get(a)!.updated), two = (value: number) => String(value).padStart(2, '0')
  const time = `${at.getFullYear()}-${two(at.getMonth() + 1)}-${two(at.getDate())} ${two(at.getHours())}:${two(at.getMinutes())}`
  const { output } = await say(['projects'], { window: true, open: { id: a, name: 'Project a' } }) as Answer
  assert.deepEqual(output.split('\n'), [`${a}  Project a  ${time}  open in the window`, `${b}  Two lines !  ${time}`, `${c}  Untitled edit  ${time}`])
  const { result } = await run('projects')
  assert.deepEqual(result.projects[1], { id: b, name: 'Two\nlines\t!', updated: new Date(store.records.get(b)!.updated).toISOString(), open: false, original: false })
  assert.deepEqual((await run('projects', '--deleted')).result.projects.map(({ id }: { id: string }) => id), [d])
  store.records.clear()
  assert.equal((await say(['projects']) as Answer).output, 'There are no projects.')
  assert.equal((await say(['projects', '--deleted']) as Answer).output, 'There are no deleted projects.')
})

test('a project is found by its id, the start of it, or its exact name', async () => {
  const { say, run, store } = mattcut()
  for (const wanted of [a, 'aaaa', 'Project a']) assert.equal((await run('state', '--project', wanted)).result.id, a, wanted)
  assert.deepEqual(failed(await say(['state', '--project', 'aaa'])), [3, 'Error: There is no project "aaa".\nUse mattcut projects to see them.'])
  assert.equal((await run('state', '--project', 'project a')).code, 3)
  store.records.get(b)!.project.name = 'Project a'
  assert.deepEqual(failed(await say(['state', '--project', 'Project a'])), [2, `Error: Several projects are named "Project a".\n${a}, ${b}`])
  await store.deleteProject(b)
  assert.equal((await run('state', '--project', 'Project a')).result.id, a)
  assert.equal((await run('state', '--project', b)).code, 3)
  assert.equal((await run('project', 'undelete', '--project', a)).code, 3)
  assert.equal((await run('project', 'delete', '--for-good', '--yes', '--project', a)).code, 3)
  assert.deepEqual(failed(await say(['state', '--project', 'current'])), [3, 'Error: No project is open in a window.\nUse mattcut projects to find one.'])
})

test('state writes nothing, and a change is saved with the next revision and the same playhead', async () => {
  const { run, store } = mattcut(), record = store.records.get(a)!
  record.project = { ...record.project, activeSequence: { id: 'main', name: 'Timeline 1', playhead: 4, index: 0 } }
  const before = { ...record }
  assert.equal((await run('state', '--project', a)).revision, 5)
  await settled()
  assert.deepEqual([store.saves, store.records.get(a)], [0, before])
  assert.equal((await run('project', 'rename', 'New', '--project', a)).revision, 6)
  const saved = store.records.get(a)!
  assert.deepEqual([store.saves, saved.revision, saved.project.name, saved.project.activeSequence!.playhead], [1, 6, 'New', 4])
  assert.equal((await store.projects())[0].id, a)
})

test('undo goes on between commands for the three projects used last', async () => {
  const { run, pages } = mattcut()
  for (const id of [a, b, c]) assert.equal((await run('split', '--all', '--at', '1', '--project', id)).result.changed, true)
  assert.equal((await run('undo', '--project', a)).code, 0)
  await run('state', '--project', d)
  await settled()
  assert.deepEqual(pages.locked, [a, c, d])
  assert.equal((await run('undo', '--project', b)).message, 'Nothing to undo.')
  assert.equal((await run('redo', '--project', a)).code, 0)
})

test('two commands on one project at the same time are both there', async () => {
  const { run, store } = mattcut()
  const both = await Promise.all([run('split', '--item', 'm1', '--at', '1', '--project', a), run('split', '--item', 'm2', '--at', '3', '--project', a)])
  assert.deepEqual(both.map(({ code, revision }) => [code, revision]), [[0, 6], [0, 7]])
  assert.equal(store.records.get(a)!.project.segments.length, 5)
})

test('a change that cannot be saved is told, stays, and is saved with the next one', async () => {
  const { say, run, store } = mattcut()
  store.full = true
  assert.deepEqual(failed(await say(['project', 'rename', 'New', '--project', a])), [5, 'Error: The change was made, but it could not be saved. No space.'])
  assert.deepEqual(failed(await say(['project', 'new', 'X'])), [5, 'Error: The project was not made. No space.'])
  for (const id of [b, c, d]) await run('state', '--project', id)
  await settled()
  store.full = false
  assert.equal((await run('project', 'set', '--fps', '25', '--project', a)).revision, 7)
  assert.deepEqual([store.records.get(a)!.project.name, store.records.get(a)!.project.fps], ['New', 25])
})

test('--if-revision is compared with the saved project too', async () => {
  const { say, run, store } = mattcut()
  for (const words of [['project', 'rename', 'X'], ['project', 'delete'], ['project', 'duplicate'], ['project', 'open'], ['state']])
    assert.deepEqual(failed(await say([...words, '--project', a, '--if-revision', '4'])), [4, 'Error: The project is at revision 5, not 4, so nothing was changed.\nRead state again.'])
  assert.deepEqual([store.records.size, store.saves, (await store.projects())[0].deleted], [4, 0, false])
  assert.equal((await run('project', 'delete', '--project', a, '--if-revision', '5')).code, 0)
})

test('new, duplicate, delete, undelete and delete for good', async () => {
  const { say, run, store, pages } = mattcut()
  const made = await run('project', 'new', 'Reel', '--ratio', '9:16', '--fps', '25'), { id } = made.project
  assert.deepEqual([made.result, made.project, made.revision], [{ changed: true, ids: [id] }, { id, name: 'Reel' }, 0])
  assert.deepEqual([store.records.get(id)!.project.ratio, store.records.get(id)!.project.fps, store.records.get(id)!.project.resolution], ['9:16', 25, 720])
  const copy = await run('project', 'duplicate', '--project', a)
  assert.deepEqual([copy.project.name, copy.result.ids, (await store.projects())[0].id], ['Project a copy', [copy.project.id], id])
  assert.equal(((await say(['project', 'duplicate', '--project', b])) as Answer).output, 'Done: project duplicate  ' + [...store.records.values()].at(-1)!.project.id.slice(0, 8))
  await run('project', 'rename', 'Gone', '--project', a)
  const gone = await run('project', 'delete', '--project', a)
  assert.deepEqual([gone.project, gone.result], [{ id: a, name: 'Gone' }, { changed: true, ids: [] }])
  assert.equal((await run('undo', '--project', a)).code, 3)
  assert.equal(((await say(['project', 'undelete', '--project', a])) as Answer).output, 'Done: project undelete')
  assert.equal((await run('state', '--project', 'Gone')).code, 0)
  await run('project', 'delete', '--project', a)
  assert.deepEqual(failed(await say(['project', 'delete', '--for-good', '--project', a])), [2, 'Error: Deleting for good cannot be undone. Add --yes to do it.'])
  assert.equal(store.records.has(a), true)
  await run('project', 'delete', '--for-good', '--yes', '--project', a)
  assert.equal(store.records.has(a), false)
  await settled()
  assert.deepEqual(pages.locked, [])
})

test('an original from before an update stays, and commands work on one copy', async () => {
  const { say, run, store } = mattcut(), record = store.records.get(a)!
  record.old = true
  const before = { ...record }
  assert.deepEqual([(await run('state', '--project', a)).project.id, (await run('undo', '--project', a)).message, store.records.size], [a, 'Nothing to undo.', 4])
  const answer = await run('split', '--all', '--at', '1', '--project', a), { id } = answer.project
  assert.deepEqual(answer.notes, [`The project is from an older version, so a copy was made. Its id is ${id}.`])
  assert.deepEqual([store.records.get(id)!.project.upgradedFrom, store.records.get(a)], [a, before])
  assert.equal((await run('undo', '--project', id)).code, 0)
  for (const words of [['state'], ['split', '--all', '--at', '1'], ['project', 'open']])
    assert.deepEqual(failed(await say([...words, '--project', a])), [1, `Error: This is the original from before an update, which stays as it is.\n${id}`])
  assert.equal((await run('project', 'duplicate', '--project', a)).code, 0)
  assert.equal((await run('project', 'delete', '--project', a)).code, 0)
  assert.equal(store.records.get(a)!.project, before.project)
  store.records.get(b)!.old = true
  const shown = await say(['project', 'open', '--project', b]) as { show: string; notes: string[] }
  assert.equal(store.records.get(shown.show)!.project.upgradedFrom, b)
  assert.match(shown.notes[0], new RegExp(shown.show))
  store.records.get(c)!.old = true
  store.full = true
  assert.deepEqual(failed(await say(['split', '--all', '--at', '1', '--project', c])), [5, 'Error: The project was not made. No space.'])
})

test('steps from standard input work, and files wait for a later version', async () => {
  const { say, store } = mattcut(), words = ['run', '-', '--project', a]
  assert.equal(((await say(words, { input: steps([{ command: 'split', all: true, at: 1 }]) })) as Answer).code, 0)
  assert.equal(store.records.get(a)!.revision, 6)
  for (const [list, input] of [[words, steps([{ command: 'import', files: ['a.mp4'] }])], [['run', 'steps.json', '--project', a]], [['import', 'a.mp4', '--project', a]], [['project', 'save', '--project', a, '--out', 'a.mattcut']], [['project', 'load', 'a.mattcut']]] as [string[], string?][])
    assert.deepEqual(failed(await say(list, { input })), [6, 'Error: This command is not ready yet.'], list.join(' '))
  assert.equal(((await say(words, { input: btoa('no json') })) as Answer).code, 2)
})

test('with a window its project is asked for, and only what belongs there goes there', async () => {
  const { say } = mattcut(), at = { window: true, open: { id: a, name: 'Project a' } }
  assert.deepEqual(await say(['state', '--project', 'current'], { window: true }), { ask: true })
  assert.deepEqual(await say(['project', 'duplicate', '--project', 'current'], { window: true }), { ask: true, save: true })
  assert.deepEqual(await say(['state', '--project', 'current'], at), { inWindow: null })
  for (const wanted of [a, 'aaaa', 'Project a']) assert.deepEqual(await say(['undo', '--project', wanted], at), { inWindow: a })
  assert.deepEqual(await say(['project', 'open', '--project', b], at), { show: b, notes: [] })
  assert.deepEqual(await say(['project', 'open', '--project', 'current'], at), { show: a, notes: [] })
  assert.deepEqual(failed(await say(['project', 'delete', '--project', 'current'], at)), [1, 'Error: This project is open in the window. Open another one there first.'])
  assert.equal(((await say(['project', 'duplicate', '--project', 'current'], at)) as Answer).code, 0)
  assert.deepEqual(failed(await say(['project', 'duplicate', '--project', a], { window: true, open: { ...at.open, unsaved: 'No space.' } })), [5, 'Error: The project was not made. No space.'])
  assert.deepEqual(failed(await say(['project', 'delete', '--project', 'current'], { window: true, open: {} })), [4, 'Error: MattCut is busy in the window. Try again in a moment.'])
})

test('a project moves to the window with the changes of all commands, and back with those of the person', async () => {
  const { run, say, show, store, window, said, pages } = mattcut()
  await run('project', 'rename', 'By command', '--project', a)
  const running = run('project', 'set', '--fps', '25', '--project', a)
  const opening = show(a)
  await Promise.all([running, opening])
  assert.deepEqual([window.project.name, window.project.fps, window.revision, said], ['By command', 25, 7, ['Waiting for a command to finish…', undefined]])
  // The hidden page learns here that the window has it.
  assert.deepEqual(await say(['undo', '--project', a]), { inWindow: a })
  assert.deepEqual(failed(await say(['project', 'delete', '--project', a])), [1, 'Error: This project is open in the window. Open another one there first.'])
  window.rename('By hand')
  const leaving = show(b), state = await run('state', '--project', a)
  await leaving
  assert.deepEqual([state.result.name, state.revision], ['By hand', 8])
  assert.equal(store.records.get(a)!.project.name, 'By hand')
  await settled()
  assert.deepEqual(pages.locked, [a, b])
})

test('a command that comes while the window waits for the project goes to the window', async () => {
  const { run, say, show, window, store } = mattcut()
  await run('state', '--project', a)
  const opening = show(a), later = await say(['project', 'rename', 'Late', '--project', a])
  await opening
  if ('inWindow' in later) assert.equal(later.inWindow, a)
  else assert.equal(window.project.name, 'Late')
  assert.equal(window.project.name, store.records.get(a)!.project.name)
})

test('when the last save fails the project stays where it is, with its changes', async () => {
  const { run, show, store, window, desk } = mattcut()
  await show(b)
  await window.saved()
  store.full = true
  assert.equal((await run('project', 'rename', 'Unsaved', '--project', a)).code, 5)
  await assert.rejects(show(a), (error) => error instanceof Kept && error.message === 'No space.')
  assert.deepEqual([window.project.id, desk.busy], [b, false])
  store.full = false
  assert.equal((await run('state', '--project', a)).result.name, 'Unsaved')
  store.full = true
  window.rename('By hand')
  await assert.rejects(show(c), (error) => error instanceof Kept && error.message === 'Unsaved · check storage')
  assert.deepEqual([window.project.id, window.project.name], [b, 'By hand'])
  store.full = false
  assert.equal((await run('state', '--project', c)).code, 0)
  await show(a)
  assert.deepEqual([window.project.name, store.records.get(b)!.project.name], ['Unsaved', 'By hand'])
})

test('the window gives up after 30 seconds and keeps its project', async (t) => {
  const { sessions, show, window } = mattcut()
  await show(b)
  let finish = () => {}
  const work = sessions.use(a, async () => {
    await sessions.get(a)
    await new Promise<void>((done) => { finish = done })
  })
  await settled()
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const opening = assert.rejects(show(a), { message: 'A command is still working on this project. Try again in a moment.', code: 4 })
  await settled()
  t.mock.timers.tick(30_000)
  await opening
  assert.equal(window.project.id, b)
  finish()
  await work
  await settled()
  await show(a)
  assert.equal(window.project.id, a)
})

test('two projects opened at once in the window leave only the lock of the last one', async () => {
  const { show, pages, window } = mattcut()
  await show(a)
  await Promise.all([show(b), show(c)])
  await settled()
  assert.deepEqual(pages.locked, [window.project.id])
})

test('deleting in the window waits for the command, and one that comes meanwhile finds nothing', async () => {
  const { run, desk, store, pages } = mattcut()
  await run('state', '--project', a)
  const renaming = run('project', 'rename', 'Last', '--project', a)
  const deleting = desk.own(a, () => store.deleteProject(a)), after = run('state', '--project', a)
  assert.deepEqual([(await renaming).code, await deleting, store.records.get(a)!.project.name], [0, undefined, 'Last'])
  assert.ok([0, 3].includes((await after).code))
  await settled()
  assert.equal((await run('state', '--project', a)).code, 3)
  assert.deepEqual(pages.locked, [])
})
