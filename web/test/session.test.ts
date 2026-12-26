import assert from 'node:assert/strict'
import { mock, test } from 'node:test'
import { makeCompound, openCompound } from '../src/compounds'
import { frameTime, example, shot } from './session-example'
import { patchShot } from '../src/editing'
import type { Project } from '../src/project'
import { updateItems } from '../src/selection'
import { createSequence, currentSequence, switchSequence } from '../src/sequences'
import { advance, Session, type Cursor } from '../src/session'

type Saved = { project: Project; revision: number }
/** A session with an open project and a list of what it saved. */
function opened(p = example(), store?: (p: Project) => Promise<void>) {
  const saved: Saved[] = []
  const session = new Session((project, revision) => {
    saved.push({ project, revision })
    return store?.(project) ?? Promise.resolve()
  })
  const at: Cursor = { time: 0, ids: [] }
  session.view = { cursor: () => ({ ...at }) }
  session.open(p)
  return { session, saved, at }
}
const settled = () => new Promise((done) => setImmediate(done))
const zoom = (p: Project, name: string): Project => ({ ...p, background: name })
const change = (session: Session, name: string) => session.edit(session.project, zoom(session.project, name))

test('an edit passes the rules, and one that breaks them changes nothing', async () => {
  const p = example(), locked = updateItems(p, ['m2'], (item) => ({ ...item, locked: true }))
  const { session, saved } = opened(locked)
  await settled()
  const now = session.project
  assert.throws(() => session.edit(now, { ...now, segments: now.segments.filter(({ id }) => id !== 'm2') }), { message: 'Unlock this item first.' })
  assert.deepEqual([session.project === now, session.revision, session.canUndo, saved.length], [true, 0, false, 1])
  // Two overlays on one place: the second one gets its own track, and the duration follows the last item.
  session.edit(now, { ...now, overlays: [...now.overlays!, shot('n', 0, 12, { track: 'o1' })] })
  assert.notEqual(session.project.overlays!.at(-1)!.track, 'o1')
  assert.equal(session.project.duration, 12)
})

test('advance does not compare two timelines', () => {
  const p = createSequence(updateItems(example(), ['m1'], (item) => ({ ...item, locked: true })), 'Second', 0)
  const back = switchSequence(p, 'main', 0)
  assert.equal(advance(p, back).project.segments.length, 3)
  assert.equal(currentSequence(advance(back, p).project).name, 'Second')
})

test('an edit inside a compound clip fits its shots and counts the linked items that go', () => {
  const { project, id } = makeCompound(example(), ['m2'])
  const inside = openCompound(project, project.segments.find((one) => one.id === id)!, frameTime(75))
  const { project: next } = advance(inside, patchShot(inside, inside.segments[0], { end: 1 }))
  const outer = switchSequence(next, 'main', 0)
  assert.equal(outer.segments.find((one) => one.id === id)!.end, 3)
  assert.equal(outer.duration, 7)
})

test('undo and redo go through 40 steps, keep the name and bring playhead and selection back', () => {
  const { session, at } = opened()
  for (let i = 0; i < 45; i++) {
    Object.assign(at, { time: i / 10, ids: ['i' + i] })
    change(session, 'step ' + i)
  }
  session.rename('New name')
  Object.assign(at, { time: 7, ids: ['last'] })
  assert.deepEqual(session.history(true), { cursor: { time: 4.4, ids: ['i44'] } })
  assert.deepEqual([session.project.background, session.project.name], ['step 43', 'New name'])
  let steps = 1
  while (session.history(true)) steps++
  assert.deepEqual([steps, session.project.background, session.canUndo], [40, 'step 4', false])
  let last: Cursor | undefined
  while (session.canRedo) last = session.history(false)!.cursor
  assert.deepEqual([session.project.background, last], ['step 44', { time: 7, ids: ['last'] }])
  session.history(true)
  change(session, 'other')
  assert.equal(session.history(false), undefined)
})

test('the steps of one drag are one step, and the next drag is another', () => {
  const { session } = opened()
  for (const drag of ['a', 'b']) {
    session.startGesture()
    assert.equal(session.busy, true)
    for (const step of [1, 2, 3]) change(session, drag + step)
    session.endGesture()
    assert.equal(session.busy, false)
  }
  session.history(true)
  assert.equal(session.project.background, 'a3')
  session.history(true)
  assert.equal(session.project.background, undefined)
})

test('an edit from an old render is refused only when a command came in between', () => {
  const { session } = opened()
  const old = session.project
  change(session, 'by the person')
  session.edit(old, zoom(old, 'from the same render'))
  assert.equal(session.project.background, 'from the same render')
  const before = session.project
  session.rename('By command', 'command')
  const now = session.project, { revision } = session
  for (const act of [() => session.edit(before, zoom(before, 'late')), () => session.mark(before, zoom(before, 'late'))])
    assert.throws(act, { message: 'A command changed the project. Try again.' })
  assert.deepEqual([session.project === now, session.revision], [true, revision])
  change(session, 'next')
  assert.deepEqual([session.project.background, session.project.name], ['next', 'By command'])
})

test('a mark is a step without a place for the playhead, also in the middle of a drag', () => {
  const { session, at } = opened()
  at.time = 3
  session.startGesture()
  change(session, 'drag')
  session.mark(session.project, { ...session.project, markers: [3] })
  assert.deepEqual(session.history(true), { cursor: undefined })
  assert.deepEqual([session.project.markers, session.project.background], [undefined, 'drag'])
})

test('switches of the angle become a step below the edit that ends the playback', () => {
  const { session } = opened()
  const seen: number[] = []
  session.view = {
    cursor: () => ({ time: 2, ids: [] }),
    cuts: (previous, next, time) => {
      seen.push(time)
      return { step: { ...previous, zoom: true }, project: { ...next, zoom: true } }
    },
  }
  session.edit(session.project, zoom(session.project, 'edit'), 1.5)
  assert.deepEqual(seen, [1.5])
  assert.deepEqual([session.project.background, session.project.zoom], ['edit', true])
  session.history(true)
  assert.deepEqual([session.project.background, session.project.zoom], [undefined, true])
  session.history(true)
  assert.equal(session.project.zoom, false)
  session.offer(zoom(session.project, 'offered'))
  session.history(false)
  assert.equal(session.project.background, 'offered')
})

test('the revision counts edits, undo, redo and names, and a project opens with its own', async () => {
  const { session, saved } = opened()
  change(session, 'one')
  session.history(true)
  session.history(false)
  session.rename('Name')
  assert.equal(session.revision, 4)
  await settled()
  assert.deepEqual(saved.map(({ revision, project }) => [revision, project.name]), [[4, 'Name']])
  session.open(example(), 17)
  assert.deepEqual([session.revision, session.canUndo], [17, false])
  assert.ok(!('revision' in session.project))
  session.open(example())
  assert.equal(session.revision, 0)
})

test('the project is saved with the playhead that the interface sets right after a change', async () => {
  const { session, saved, at } = opened(createSequence(example(), 'Second', 0))
  const heard: string[] = []
  session.subscribe(() => heard.push(session.status))
  session.edit(session.project, switchSequence(session.project, 'main', 0))
  at.time = 4
  await settled()
  assert.equal(currentSequence(saved.at(-1)!.project).playhead, 4)
  assert.deepEqual([...new Set(heard)], ['Local project', 'Saving…', 'Saved locally'])
  assert.equal(currentSequence(session.project).playhead, 0, 'the open project itself keeps its object')
})

test('a resting playhead is saved after 350 ms without a new revision, and only with several timelines', async (t) => {
  const one = opened()
  await settled()
  assert.equal(one.session.savePlayhead(), undefined)
  const { session, saved, at } = opened(createSequence(example(), 'Second', 0))
  session.edit(session.project, switchSequence(session.project, 'main', 0))
  await settled()
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const { length } = saved
  session.savePlayhead()!()
  at.time = 2
  session.savePlayhead()
  t.mock.timers.tick(349)
  assert.equal(saved.length, length)
  t.mock.timers.tick(1)
  await settled()
  assert.equal(saved.length, length + 1)
  assert.deepEqual([currentSequence(saved.at(-1)!.project).playhead, saved.at(-1)!.revision], [2, session.revision])
})

test('the state of the saves counts one that waits, goes on or failed, but not a resting playhead', async (t) => {
  let end: { done: () => void; fail: (error: Error) => void } | undefined
  const { session } = opened(createSequence(example(), 'Second', 0), () => new Promise<void>((done, fail) => { end = { done, fail } }))
  const states: string[] = []
  session.subscribe(() => { if (states.at(-1) !== session.saveState) states.push(session.saveState) })
  await settled()
  end!.done()
  await settled()
  assert.equal(session.saveState, 'saved')
  change(session, 'one')
  assert.equal(session.saveState, 'saving', 'at once, before the save begins')
  await settled()
  const first = end!, saved = session.until((state) => state === 'saved')
  change(session, 'two')
  await settled()
  first.done()
  await settled()
  assert.equal(session.saveState, 'saving', 'the second change waits')
  end!.fail(Error('broken'))
  await settled()
  assert.equal(session.saveState, 'failed')
  session.retry()
  assert.equal(session.saveState, 'saving')
  await settled()
  end!.done()
  assert.equal(await saved, 'saved')

  t.mock.timers.enable({ apis: ['setTimeout'] })
  session.savePlayhead()
  assert.equal(session.saveState, 'saved')
  t.mock.timers.tick(350)
  assert.deepEqual([session.saveState, states.at(-1)], ['saving', 'saving'])
  await settled()
  end!.done()
  await settled()
  assert.equal(session.saveState, 'saved')
})

test('a save that fails shows it, and says more when the original of an old draft has no room', async () => {
  let failure: Error | undefined = new DOMException('full', 'QuotaExceededError')
  const { session } = opened({ ...example(), upgradedFrom: 'old' }, () => (failure ? Promise.reject(failure) : Promise.resolve()))
  await settled()
  assert.equal(session.status, 'Not saved')
  const original = 'There is not enough free space to keep the original of this project. Your changes are not saved. Free some space, or save the project as a file.'
  assert.deepEqual(session.trouble, { text: original, reason: original.replace(' Your changes are not saved.', ''), asFile: true })
  failure = undefined
  change(session, 'saved')
  await settled()
  assert.deepEqual([session.status, session.trouble], ['Saved locally', undefined])
  failure = new DOMException('full', 'QuotaExceededError')
  change(session, 'again')
  await settled()
  const space = 'There is not enough free space, so your last changes are not saved. Free some space, or save the project as a file on another drive.'
  assert.deepEqual([session.status, session.trouble], ['Not saved', { text: space, reason: space.replace(', so your last changes are not saved', ''), asFile: true }])
})

test('an earlier save that ends late does not change the status', async () => {
  const ends: (() => void)[] = []
  const { session } = opened(example(), () => new Promise((done) => ends.push(done)))
  await settled()
  change(session, 'next')
  await settled()
  ends[0]()
  await settled()
  assert.equal(session.status, 'Saving…')
  ends[1]()
  await settled()
  assert.equal(session.status, 'Saved locally')
})

test('a file is freed when neither the project nor its history has it', async () => {
  const freed = mock.method(URL, 'revokeObjectURL', () => {})
  const p = example(), { session } = opened({ ...p, clips: [{ ...p.clips[0], url: 'blob:a' }, { ...p.clips[1], url: '/demo/1.mp4' }] })
  await settled()
  const without = (id: string) => session.edit(session.project, { ...session.project, clips: session.project.clips.filter((clip) => clip.id !== id) })
  without('video')
  await settled()
  assert.equal(freed.mock.callCount(), 0)
  for (let i = 0; i < 40; i++) change(session, 'step ' + i)
  await settled()
  assert.deepEqual(freed.mock.calls.map(({ arguments: [url] }) => url), ['blob:a'])
  freed.mock.restore()
})

test('a project opens outside of a compound clip and is not told to save before', async () => {
  const saves: number[] = []
  const session = new Session((_, revision) => Promise.resolve(void saves.push(revision)))
  await settled()
  assert.deepEqual([session.ready, saves], [false, []])
  const { project, id } = makeCompound(example(), ['m2'])
  session.open(openCompound(project, project.segments.find((one) => one.id === id)!, 3), 3)
  assert.equal(currentSequence(session.project).id, 'main')
  await settled()
  assert.deepEqual([session.ready, saves], [true, [3]])
})

test('a project that opens without saving is stored with its first change', async () => {
  const saves: number[] = []
  const session = new Session((_, revision) => Promise.resolve(void saves.push(revision)))
  session.open(example(), 7, false)
  await session.saved()
  assert.deepEqual([session.ready, session.revision, saves], [true, 7, []])
  change(session, 'a')
  await session.saved()
  assert.deepEqual(saves, [8])
})

test('saved waits for changes made meanwhile, throws the error of the save and then tries again', async () => {
  const stored: (string | undefined)[] = [], waiting: (() => void)[] = []
  let full = false
  const { session } = opened(example(), ({ background }) => new Promise((done, failed) => {
    waiting.push(() => (full ? failed(Error('full')) : done(void stored.push(background))))
  }))
  const go = async () => {
    await settled()
    waiting.shift()!()
  }
  let done = false
  const all = session.saved().then(() => { done = true })
  await settled()
  change(session, 'a')
  await go()
  await settled()
  assert.equal(done, false)
  await go()
  await all
  assert.deepEqual(stored, [undefined, 'a'])
  full = true
  change(session, 'b')
  const refused = assert.rejects(session.saved(), { message: 'full' })
  await go()
  await refused
  assert.deepEqual([session.project.background, session.status], ['b', 'Not saved'])
  full = false
  const again = session.saved()
  await go()
  await again
  assert.deepEqual([stored.at(-1), session.status], ['b', 'Saved locally'])
  await session.saved()
  assert.equal(waiting.length, 0)
})

test('a command waits for rest and is refused at another revision, after its files were read', async () => {
  const { session } = opened()
  await assert.rejects(session.run('split', { all: true, at: 1 }, 'command', undefined, { expected: 1 }), {
    code: 4, message: 'The project is at revision 0, not 1, so nothing was changed.', hint: 'Read state again.',
  })
  let rested = () => {}
  const running = session.run('split', { all: true, at: 1 }, 'command', undefined, { expected: 0, rest: () => new Promise((done) => { rested = done }) })
  await settled()
  assert.equal(session.revision, 0)
  change(session, 'a')
  rested()
  await assert.rejects(running, { message: 'The project is at revision 1, not 0, so nothing was changed.' })
  assert.equal((await session.run('split', { all: true, at: 1 }, 'command', undefined, { expected: 1 })).revision, 2)
})

test('closing a session frees its files, also those of its history', async () => {
  const freed = mock.method(URL, 'revokeObjectURL', () => {})
  const p = example()
  const { session } = opened({ ...p, clips: p.clips.map((one) => ({ ...one, url: 'blob:' + one.id })) })
  await session.saved()
  session.close()
  assert.deepEqual([freed.mock.calls.map(({ arguments: [url] }) => url), session.ready], [['blob:video', 'blob:photo'], false])
  freed.mock.restore()
})
