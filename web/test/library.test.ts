import assert from 'node:assert/strict'
import { test } from 'node:test'
import { find } from '../src/commands'
import type { Answer } from '../src/commands/answering'
import { parse } from '../src/commands/cli'
import { libraryCommands } from '../src/commands/library'
import { carryOut, type Message, type Step } from '../src/commands/page'
import { Sessions } from '../src/commands/sessions'
import { Desk } from '../src/desk'
import { folderConnected, type DraftFolder } from '../src/draft-folder'
import { Kept, Owner } from '../src/owner'
import { Session } from '../src/session'
import { browser, settled } from './made-up-locks'
import { captions, madeUpFiles } from './made-up-files'
import { madeUpStore } from './made-up-store'
import { example } from './session-example'

/** The hidden page and the window of one MattCut, with projects a, b, c and d. */
function mattcut(wait?: () => Promise<void>, folder: () => Promise<DraftFolder | undefined> = async () => undefined) {
  const store = madeUpStore(), pages = browser(wait), files = madeUpFiles({ 'a.srt': captions('a.srt') })
  if (wait) store.wait = wait
  for (const id of ['d', 'c', 'b', 'a']) store.put({ ...example(), id: id.repeat(8), name: 'Project ' + id }, { revision: 5 })
  const sessions = new Sessions(store, (asked) => new Owner(asked, pages.channel(), pages.locks), () => folderConnected(folder))
  const window = new Session(store.saver()), said: (string | undefined)[] = []
  const desk = new Desk(window, (text) => said.push(text), pages.channel(), pages.locks)
  const say = (words: string[], more: Partial<Message> = {}) => carryOut({ words, window: false, busy: false, ...more }, files.port, sessions)
  return {
    store, pages, files, sessions, window, desk, said, say,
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

test('a delete that is refused leaves the project open with its steps', async () => {
  const { run, store } = mattcut()
  assert.equal((await run('split', '--all', '--at', '1', '--project', a)).revision, 6)
  assert.equal((await run('project', 'delete', '--project', a, '--if-revision', '5')).message, 'The project is at revision 6, not 5, so nothing was changed.')
  assert.equal((await run('undo', '--project', a)).code, 0)
  assert.equal((await run('project', 'delete', '--project', a, '--if-revision', '7')).code, 0)
  assert.equal((await store.projects()).find(({ id }) => id === a)!.deleted, true)
})

test('a project whose last change cannot be saved is neither deleted nor copied', async () => {
  const { say, run, store } = mattcut()
  store.full = true
  await run('project', 'rename', 'New', '--project', a)
  assert.deepEqual(failed(await say(['project', 'delete', '--project', a])), [5, 'Error: The project was not deleted, because its last change could not be saved. No space.'])
  assert.deepEqual(failed(await say(['project', 'duplicate', '--project', a])), [5, 'Error: The project was not made. No space.'])
  assert.deepEqual([store.records.size, (await store.projects()).some(({ deleted }) => deleted)], [4, false])
  store.full = false
  const { result, revision } = await run('state', '--project', a)
  assert.deepEqual([result.name, revision], ['New', 6])
  // Otherwise it keeps trying.
  assert.equal((await run('project', 'delete', '--project', a)).code, 0)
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

test('steps come from standard input or a file, and files are read by path in the hidden page', async () => {
  const { say, store, files } = mattcut(), words = ['run', '-', '--project', a]
  assert.equal(((await say(words, { input: steps([{ command: 'split', all: true, at: 1 }]) })) as Answer).code, 0)
  assert.equal(store.records.get(a)!.revision, 6)
  const missing = 'a.mp4 does not exist.'
  for (const [list, error, input] of [
    [words, 'Step 1 (import): ' + missing, steps([{ command: 'import', files: ['a.srt', 'a.mp4'] }])],
    [['run', 'steps.json', '--project', a], 'steps.json does not exist.'], [['import', 'a.srt', 'a.mp4', '--project', a], missing],
  ] as [string[], string, string?][])
    assert.deepEqual(failed(await say(list, { input })), [5, 'Error: ' + error], list.join(' '))
  assert.equal(store.records.get(a)!.revision, 6)
  assert.equal(((await say(['import', 'a.srt', '--project', a])) as Answer).code, 0)
  assert.deepEqual([store.records.get(a)!.revision, store.records.get(a)!.project.texts!.length, files.log.at(-1)], [7, 3 + 1, 'read a.srt'])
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
  await assert.rejects(show(c), (error) => error instanceof Kept && error.message === 'Your last changes are not saved. MattCut keeps trying. To be safe, save the project as a file.')
  assert.deepEqual([window.project.id, window.project.name], [b, 'By hand'])
  store.full = false
  assert.equal((await run('state', '--project', c)).code, 0)
  await show(a)
  assert.deepEqual([window.project.name, store.records.get(b)!.project.name], ['Unsaved', 'By hand'])
})

test('changes that are given up are neither saved nor in the way, also when the same project opens again', async () => {
  const { desk, window, store } = mattcut(), leave = async (id: string) => {
    const draft = await desk.read(id, store.restore, true)
    await desk.open(draft.project.id, () => window.open(draft.project, draft.revision, false), true)
  }
  await leave(b)
  store.full = true
  for (const id of [b, c]) {
    window.rename('By hand')
    await assert.rejects(window.saved())
    await leave(id)
    assert.deepEqual([window.project.name, window.trouble], ['Project ' + id[0], undefined])
  }
  store.full = false
  await window.saved()
  assert.equal(store.records.get(b)!.project.name, 'Project b')
})

test('a project that was not made is not made later either', async (t) => {
  const { say, store } = mattcut(), count = store.records.size
  t.mock.timers.enable({ apis: ['setTimeout'] })
  store.records.get(c)!.old = true
  store.full = true
  assert.deepEqual(failed(await say(['project', 'save', '--project', c, '--out', 'c.mattcut'])), [5, 'Error: The project was not made. No space.'])
  store.full = false
  t.mock.timers.tick(600_000)
  await settled()
  await settled()
  assert.equal(store.records.size, count)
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

test('with a drafts folder a change made here says when the file follows', async () => {
  const folder = (permission: PermissionState) => async () => ({ id: 'f', directory: { queryPermission: async () => permission } }) as unknown as DraftFolder
  const note = 'The drafts folder is updated when the project is next opened in the MattCut window.'
  const { say, run, store } = mattcut(undefined, folder('granted'))
  const notes = async (...words: string[]) => (await run(...words)).notes
  const twice = steps([{ command: 'split', all: true, at: 1 }, { command: 'split', all: true, at: 3 }])
  assert.deepEqual(JSON.parse((await say(['run', '-', '--project', a, '--json'], { input: twice }) as Answer).output).notes, [note])
  for (const words of [['undo', '--project', a], ['project', 'rename', 'N', '--project', a], ['project', 'new', 'X'], ['project', 'duplicate', '--project', a]]) assert.deepEqual(await notes(...words), [note], words.join(' '))
  for (const words of [['project', 'rename', 'N', '--project', a], ['state', '--project', a], ['projects'], ['project', 'delete', '--project', a], ['project', 'undelete', '--project', a]])
    assert.deepEqual(await notes(...words), [], words.join(' '))
  store.records.get(b)!.old = true
  const old = await notes('split', '--all', '--at', '1', '--project', b)
  assert.deepEqual([old.length, old[1]], [2, note])
  for (const other of [async () => undefined, folder('prompt'), folder('denied'), async () => { throw Error('Unreadable.') }]) {
    const { run, store } = mattcut(undefined, other), answer = await run('split', '--all', '--at', '1', '--project', a)
    assert.deepEqual([answer.code, answer.notes, store.records.get(a)!.revision], [0, [], 6])
  }
})

test('commands that meet a handover each happen once, in 500 random orders', async (t) => {
  const { text } = Blob.prototype
  const went = { page: 0, window: 0, waited: 0, during: 0 }
  for (let round = 1; round <= 500; round++) {
    let seed = round * 7919
    const random = (below: number) => (seed = (seed * 48271) % 2147483647) % below
    const wait = async () => {
      for (let turns = random(5); turns; turns--) await new Promise((done) => setImmediate(done))
    }
    // Steps are read while the command has the project, so the handover can come in the middle of it.
    t.mock.method(Blob.prototype, 'text', async function (this: Blob) {
      const read = await text.call(this)
      await wait()
      return read
    })
    const { say, run, store, desk, window, pages, said } = mattcut(wait), byPage: number[] = [], byWindow: number[] = []
    const start = () => window.project.texts!.find(({ id }) => id === 'high')!.start
    const near = (value: number, wanted: number, what: string) => assert.ok(Math.abs(value - wanted) < 1e-6, `round ${round}: ${what} is ${value}, not ${wanted}`)
    const sum = (list: number[]) => list.reduce((all, one) => all + one, 0)
    /** As the main process brings a command to its page. The sum of the ways shows which commands happened, and how often. */
    async function move(by: number) {
      const answer = await say(['run', '-', '--project', a], { input: steps([{ command: 'move', item: 'high', by }]) })
      if ('code' in answer) {
        assert.equal(answer.code, 0, answer.error)
        return void byPage.push(by)
      }
      assert.deepEqual(answer, { inWindow: a })
      while (desk.busy) await new Promise((done) => setImmediate(done))
      assert.equal(window.project.id, a)
      await window.run('move', { item: 'high', by }, 'command')
      await window.saved()
      byWindow.push(by)
    }
    await run('state', '--project', a)
    const queued = [move(0.1), move(0.3)]
    await wait()
    let atOpening = NaN
    const opening = desk.read(a, store.restore).then((draft) => desk.open(a, () => {
      window.open(draft.project, draft.revision)
      atOpening = start()
      near(store.records.get(a)!.project.texts!.find(({ id }) => id === 'high')!.start, atOpening, 'the saved place at the opening')
    }))
    for (let turns = random(12); turns && desk.busy; turns--) await new Promise((done) => setImmediate(done))
    went.during += Number(desk.busy)
    const third = move(0.9)
    await Promise.all([...queued, third, opening])
    await window.saved()
    near(atOpening, 5 + sum(byPage), 'the place at the opening')
    near(start(), 6.3, 'the place at the end')
    const { project, revision } = store.records.get(a)!
    near(project.texts!.find(({ id }) => id === 'high')!.start, 6.3, 'the saved place')
    assert.deepEqual([byPage.length + byWindow.length, revision, pages.locked], [3, 8, [a]], `round ${round}`)
    went.waited += Number(said.length > 0)
    went.page += byPage.length
    went.window += byWindow.length
  }
  assert.equal(went.waited, 500, 'the window waits for the hidden page in each round')
  assert.ok(went.page > 100 && went.window > 100 && went.during > 400, JSON.stringify(went))
})

test('a project is saved as a file and comes back as a new project', async () => {
  const { run, store, files } = mattcut(), save = ['project', 'save', '--project', a, '--out', 'sub/中文 a.MATTCUT']
  store.records.get(a)!.project.clips = []
  store.records.get(a)!.project.segments = []
  store.records.get(a)!.project.overlays = []
  const before = store.saves, answer = await run(...save), blob = files.written.get('sub/中文 a.MATTCUT')!
  assert.deepEqual([answer.code, answer.result, answer.revision, store.saves], [0, { path: 'C:/x/sub/中文 a.MATTCUT', bytes: blob.size }, 5, before])
  assert.deepEqual([(await run(...save)).message, (await run(...save, '--overwrite')).code], ['sub/中文 a.MATTCUT exists already.', 0])
  assert.deepEqual((await run('project', 'save', '--project', a, '--out', 'a.zip')).message, '--out needs a file that ends in .mattcut.')
  files.at['a.mattcut'] = new File([blob], 'a.mattcut')
  const loaded = await run('project', 'load', 'a.mattcut'), again = await run('project', 'load', 'a.mattcut')
  assert.deepEqual([loaded.code, loaded.project.name, loaded.revision], [0, 'Project a', 0])
  assert.equal(new Set([a, loaded.project.id, again.project.id]).size, 3)
  assert.deepEqual(store.records.get(loaded.project.id)!.project.texts!.map(({ text }) => text), store.records.get(a)!.project.texts!.map(({ text }) => text))
  files.at['bad.mattcut'] = new File(['nothing'], 'bad.mattcut')
  const count = store.records.size, bad = await run('project', 'load', 'bad.mattcut')
  assert.deepEqual([bad.code, (await run('project', 'load', 'none.mattcut')).message, store.records.size], [5, 'none.mattcut does not exist.', count])
  store.full = true
  assert.deepEqual([(await run('project', 'load', 'a.mattcut')).message, store.records.size], ['The project was not made. No space.', count])
})

test('the target is checked before the work, and missing sources are all named', async () => {
  const { run, store, files } = mattcut(), { project } = store.records.get(a)!
  project.clips = project.clips.map((clip) => ({ ...clip, linked: {} as FileSystemFileHandle, offline: true }))
  const answer = await run('project', 'save', '--project', a, '--out', 'a.mattcut')
  assert.deepEqual([answer.code, answer.message, answer.hint], [5, 'These sources are missing: video.mp4, photo.png.', 'Open the project in MattCut and relink them in Media.'])
  assert.deepEqual([files.log, (await run('project', 'save', '--project', 'none', '--out', 'b.mattcut')).code, files.log.length], [['target a.mattcut'], 3, 1])
})

test('a file is written from the project as it is saved, with the change of the last command', async () => {
  const { run, store } = mattcut()
  store.records.get(a)!.project.clips = []
  await run('project', 'rename', 'New', '--project', a)
  const { project, revision } = await run('project', 'save', '--project', a, '--out', 'a.mattcut')
  assert.deepEqual([project.name, revision], ['New', 6])
  assert.deepEqual((await run('project', 'save', '--project', a, '--out', 'b.mattcut', '--if-revision', '5')).code, 4)
  store.records.get(b)!.old = true
  store.records.get(b)!.project.clips = []
  const copy = await run('project', 'save', '--project', b, '--out', 'b.mattcut')
  assert.deepEqual([copy.code, copy.notes, store.records.get(copy.project.id)!.project.upgradedFrom], [0, [`The project is from an older version, so a copy was made. Its id is ${copy.project.id}.`], b])
  assert.equal((await run('project', 'save', '--project', b, '--out', 'c.mattcut')).hint, copy.project.id)
})

test('the window saves its project first when a file is written from it', async () => {
  const { say, files } = mattcut(), save = (project: string) => ['project', 'save', '--project', project, '--out', 'a.mattcut'], at = (open: object) => ({ window: true, open })
  assert.deepEqual(await say(save('current'), { window: true }), { ask: true, save: true, project: null })
  assert.deepEqual(await say(save('Project b'), { window: true }), { ask: true, save: true, project: b })
  assert.deepEqual(failed(await say(save('current'), at({ id: a, busy: true }))), [4, 'Error: MattCut is busy in the window. Try again in a moment.'])
  assert.deepEqual(failed(await say(save(a), at({ id: a, unsaved: 'No space.' }))), [5, 'Error: The project could not be saved in the window. No space.'])
  assert.deepEqual(files.log, [])
  await say(save('current'), at({ id: a }))
  await say(save(b), at({ id: a, busy: true }))
  assert.deepEqual(files.log, ['target a.mattcut', 'target a.mattcut'])
})
