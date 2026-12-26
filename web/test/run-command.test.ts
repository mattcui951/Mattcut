import assert from 'node:assert/strict'
import { test } from 'node:test'
import { find } from '../src/commands'
import { CommandError } from '../src/commands/command'
import { stateOf } from '../src/commands/state'
import type { Project } from '../src/project'
import { updateItems } from '../src/selection'
import { Session } from '../src/session'
import { madeUpFiles } from './made-up-files'
import { clip, example } from './session-example'

function opened(p = example()) {
  const saved: { project: Project; revision: number }[] = []
  const session = new Session((project, revision) => {
    saved.push({ project, revision })
    return Promise.resolve()
  })
  session.open(p)
  return { session, saved }
}
const settled = () => new Promise((done) => setImmediate(done))
const file = (steps: unknown) => new File([typeof steps === 'string' ? steps : JSON.stringify(steps)], 'steps.json')
const run = (session: Session, steps: unknown) => session.run('run', { file: file(steps) }, 'command', undefined, madeUpFiles().port)

test('many commands are one step, and a later one uses the results of an earlier one', async () => {
  const { session, saved } = opened({ ...example(), follow: { text: false, audio: false, overlay: false } }), before = session.project
  await settled()
  const result = await run(session, [
    { command: 'split', item: 'm1', at: 1, as: 'second' }, { command: 'delete', item: '$second' },
    { command: 'split', item: ['low', 'z'], at: 1.5, as: 'both' }, { command: 'delete', item: ['$both', '$both[1]'] },
    { command: 'add', media: 'photo', to: 2, as: 'still' }, { command: 'move', item: '$still', swap: 'previous' },
    { command: 'project set', stillSeconds: 4 },
  ])
  const { project } = session, [low] = project.texts!, z = project.overlays!.find(({ id }) => id === 'z')!
  assert.deepEqual(project.segments.map(({ id, start, end }) => [id === 'm1' || id === 'm2' || id === 'm3' ? id : 'still', start, end]), [['m1', 0, 1], ['m2', 1, 4], ['still', 4, 6], ['m3', 6, 10]])
  assert.deepEqual([low.end, z.end, project.stillSeconds, session.revision], [1.5, 1.5, 4, 1])
  assert.ok(result.ids.includes(project.segments[2].id))
  await settled()
  assert.deepEqual(saved.map(({ revision }) => revision), [0, 1])
  await session.run('undo')
  assert.deepEqual([session.project.segments, session.canUndo], [before.segments, false])
})

test('steps that fail leave project, history, revision and the saved record as they were', async () => {
  const { session, saved } = opened(updateItems(example(), ['s2'], (item) => ({ ...item, locked: true })))
  await session.run('project set', { fps: 25 })
  await session.run('undo')
  await settled()
  const { project, revision } = session, records = saved.length
  await assert.rejects(
    run(session, [{ command: 'delete', item: 'x' }, { command: 'split', all: true, at: 3 }, { command: 'delete', item: 's2' }]),
    (error: CommandError) => error instanceof CommandError && error.code === 1 && /^Step 3 \(delete\): Unlock/.test(error.message),
  )
  await settled()
  assert.deepEqual([session.project === project, session.revision, session.canUndo, session.canRedo, saved.length], [true, revision, false, true, records])
})

test('a step whose file cannot be read by its path is refused, and nothing changes', async () => {
  const { session, saved } = opened()
  await session.run('project set', { fps: 25 })
  await session.run('project set', { fps: 60 })
  await session.run('undo')
  await settled()
  const { project, revision } = session, records = saved.length, state = JSON.stringify(stateOf(project, revision))
  const error = await run(session, [{ command: 'delete', item: 'x' }, { command: 'split', all: true, at: 3 }, { command: 'import', files: 'C:/clip.mp4' }]).then(() => undefined, (one: CommandError) => one)
  assert.deepEqual([error?.code, error?.message, error?.hint, error?.problems], [5, 'Step 3 (import): C:/clip.mp4 does not exist.', undefined, ['C:/clip.mp4 does not exist.']])
  await settled()
  assert.ok(session.project === project)
  assert.equal(JSON.stringify(stateOf(session.project, session.revision)), state)
  assert.deepEqual([session.revision, session.canUndo, session.canRedo, saved.length], [revision, true, true, records])
  await session.run('redo')
  assert.equal(session.project.fps, 60)
  await session.run('undo')
  await session.run('undo')
  assert.deepEqual([session.project.fps, session.canUndo], [undefined, false])
})

test('steps that are wrong are refused before anything is read, with their number and command', async (t) => {
  const entry = find('import'), { load } = entry
  let reads = 0
  entry.load = async () => void reads++
  t.after(() => (entry.load = load))
  const { session } = opened(), good = { command: 'delete', item: 'x' }
  const wrong: [unknown, number, RegExp][] = [
    ['[{', 2, /not valid JSON/], [{}, 2, /JSON list/], [[], 2, /at least one step/], [Array(1001).fill(good), 2, /1001 steps. At most 1000/],
    [[good, {}], 2, /^Step 2 \(no command\): A step needs a "command"/], [[good, null], 2, /^Step 2/], [[good, { command: 'delet' }], 2, /^Step 2 \(delet\): There is no command/],
    [[good, { command: 'delete', items: 'x' }], 2, /^Step 2 \(delete\): .*no parameter "items"/],
    ...['undo', 'redo', 'project rename', 'run', 'state'].map((command): [unknown, number, RegExp] => [[good, { command }], 2, new RegExp(`^Step 2 \\(${command}\\): This command cannot be a step`)]),
    [[good, { command: 'delete', item: '$later' }, { ...good, as: 'later' }], 2, /^Step 2 .*No earlier step is named "later"/],
    [[{ ...good, as: 'a b' }], 2, /^Step 1 .*letters and digits/], [[{ ...good, as: 'one' }, { ...good, as: 'one' }], 2, /^Step 2 .*Two steps/],
    [[{ command: 'split', item: 'x', at: 1, as: 'half' }, { command: 'delete', item: '$half[1]' }], 3, /^Step 2 .*"half" has 1 results/],
    [[good, good], 3, /^Step 2 \(delete\): There is no item with the id "x"/],
  ]
  for (const [steps, code, message] of wrong) {
    const failed = await run(session, steps).then(() => undefined, (error: CommandError) => error)
    assert.deepEqual([failed?.code, message.test(failed?.message ?? '')], [code, true], `${message}: ${failed?.message}`)
  }
  assert.deepEqual([reads, session.revision, session.canUndo], [0, 0, false])
})

test('every file is read before the first step is carried out, and the steps see edits made until then', async (t) => {
  const entry = find('import'), { load, parameters } = entry
  const { session } = opened(), order: string[] = []
  // Steps hold paths, which nothing reads yet, so the test gives import no file.
  entry.parameters = parameters.map((one) => ({ ...one, needed: undefined }))
  entry.load = async () => {
    await settled()
    order.push(session.project.background ?? 'untouched')
    return { media: [clip('new' + order.length, 'video', 3)], cues: [], problems: [], songs: 0 }
  }
  t.after(() => Object.assign(entry, { load, parameters }))
  const running = run(session, [{ command: 'delete', item: 'x' }, { command: 'import', mediaOnly: true, as: 'one' }, { command: 'import', as: 'two' }, { command: 'add', media: '$one' }, { command: 'delete', item: '$two' }])
  session.edit(session.project, { ...session.project, background: 'person' })
  await running
  assert.equal(order.length, 2)
  const { clips, segments, background, overlays } = session.project
  assert.deepEqual([clips.slice(2).map(({ id }) => id), segments.length, segments[3].clipId, background, overlays!.length], [['new1', 'new2'], 4, 'new1', 'person', 2])
  await session.run('undo')
  assert.deepEqual([session.project.clips.length, session.project.background, session.canUndo], [2, 'person', true])
})

test('1000 steps go through in one', async () => {
  const { session } = opened()
  await run(session, Array.from({ length: 1000 }, (_, i) => ({ command: 'move', item: 'low', by: i % 2 ? -0.1 : 0.1 })).concat())
  assert.equal(session.canUndo, false)
  await run(session, Array.from({ length: 1000 }, () => ({ command: 'move', item: 'low', by: 0.001 })))
  assert.deepEqual([session.revision, Math.round(session.project.texts![0].start * 1000)], [1, 1000])
})
