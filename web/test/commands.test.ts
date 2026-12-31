import assert from 'node:assert/strict'
import { mock, test } from 'node:test'
import { commands, find, load } from '../src/commands'
import { failure } from '../src/commands/cli'
import { check, CommandError, nearest, readTime, type Command, type Values } from '../src/commands/command'
import { stateOf } from '../src/commands/state'
import { blank, type Project } from '../src/project'
import { allItems, updateItems } from '../src/selection'
import { Session, type Cursor, type Origin } from '../src/session'
import { clip, example, sample, shot, sound, title, track } from './session-example'

function opened(p = example()) {
  const saved: { project: Project; revision: number }[] = [], at: Cursor = { time: 0, ids: [] }
  const session = new Session((project, revision) => {
    saved.push({ project, revision })
    return Promise.resolve()
  })
  session.view = { cursor: () => ({ ...at }) }
  session.open(p)
  return { session, saved, at }
}
const settled = () => new Promise((done) => setImmediate(done))
const place = (p: Project, id: string) => {
  const { start, end, track } = allItems(p).find((item) => item.id === id)!
  return [start, end, track]
}
const refusal = (code: number, message: string | RegExp, hint?: string | RegExp) => (error: unknown) => {
  assert.ok(error instanceof CommandError, String(error))
  assert.equal(error.code, code, error.message)
  assert[typeof message === 'string' ? 'equal' : 'match'](error.message, message as never)
  if (hint) assert.match(error.hint ?? '', new RegExp(hint))
  return true
}
/** Runs one command on the example and gives the project and the result. */
async function after(name: string, values: Values, p = example()) {
  const { session } = opened(p), result = await session.run(name, values, 'command')
  return { p: session.project, result, session }
}

test('values are checked before a command runs, and numbers and times can be written', async () => {
  const { session } = opened(), before = session.project
  const wrong: [string, Values, number, RegExp, RegExp?][] = [
    ['spilt', {}, 2, /no command "spilt"/, /"split"/],
    ['split', { item: 'm1', att: 1 }, 2, /no parameter "att"/, /"at"/],
    ['split', { item: 'm1' }, 2, /needs --at/],
    ['split', { at: 1 }, 2, /exactly one of --item, --all/],
    ['split', { at: 1, all: true, item: 'm1' }, 2, /exactly one/],
    ['split', { item: 'm1', at: 'soon' }, 2, /--at needs a time/],
    ['split', { item: 'nobody', at: 1 }, 3, /no item with the id "nobody"/, /state/],
    ['add', { media: 'nothing' }, 3, /no source/],
    ['move', { item: 'm1' }, 2, /exactly one/],
    ['move', { item: 'm1', to: 1, by: 1 }, 2, /exactly one/],
    ['move', { item: 'm1', to: 1, track: 'up' }, 2, /exactly one/],
    ['move', { item: ['m1', 'm2'], swap: 'next' }, 2, /one shot/],
    ['move', { item: 'x', track: 'Overlay 9' }, 3, /no track/, /Overlay 1/],
    ['trim', { item: 'm1', start: 0, end: 1 }, 2, /exactly one/],
    ['project set', {}, 2, /at least one/],
    ['project set', { fps: 31 }, 2, /one of these/],
    ['project set', { frameStep: 1.5 }, 2, /whole number/],
    ['project rename', { name: '' }, 2, /1 to 80/],
    ['project rename', { name: 'x'.repeat(81) }, 2, /1 to 80/],
    ['import', { files: ['C:/a.mp4'] }, 5, /was not read/],
    ['undo', {}, 1, /^Nothing to undo\.$/],
    ['redo', {}, 1, /^Nothing to redo\.$/],
  ]
  for (const [name, values, code, message, hint] of wrong) await assert.rejects(session.run(name, values), refusal(code, message, hint?.source))
  assert.deepEqual([session.project === before, session.revision, session.canUndo], [true, 0, false])
  assert.deepEqual(check(find('split'), { item: 'm1', at: '1:02.5' }), { item: ['m1'], at: 62.5 })
  assert.deepEqual(check(find('project set'), { fps: '60' }), { fps: 60 })
  assert.deepEqual(['12.5', '1:02.5', '1:00:00', '.5', '1:60', '-1', 'x', '1:2'].map(readTime), [12.5, 62.5, 3600, 0.5, NaN, NaN, NaN, NaN])
  assert.equal(nearest('zzzzzzz', ['split', 'trim']), undefined)
})

test('split gives the new right halves in the order of the items', async () => {
  const { p, result } = await after('split', { item: ['s1', 'm2', 'low'], at: 3 })
  assert.equal(result.ids.length, 2)
  assert.deepEqual(result.ids.map((id) => place(p, id)), [[3, 4, 'a1'], [3, 5, undefined]])
  assert.equal((await after('split', { all: true, at: 1.5 })).result.ids.length, 5)
})

test('trim stops where there is no more room and says so', async () => {
  const inside = await after('trim', { item: 'm3', end: 7 })
  assert.deepEqual([place(inside.p, 'm3'), inside.result.notes], [[5, 7, undefined], []])
  const next = await after('trim', { item: 'x', end: 5 })
  assert.deepEqual(place(next.p, 'x'), [0, 4, 'o1'])
  assert.match(next.result.notes[0], /The end stops at 4 s/)
  await assert.rejects(after('trim', { item: 'x', end: 3, ripple: true }), refusal(2, /--ripple/))
  assert.deepEqual(place((await after('trim', { item: 'y', start: 5, ripple: true })).p, 'y'), [4, 5, 'o1'])
})

test('move puts the first item at a time, at a cut, on another track or next to its neighbour', async () => {
  const overlay = await after('move', { item: ['y', 'low'], to: 4.5 })
  assert.deepEqual([place(overlay.p, 'y'), place(overlay.p, 'low').slice(0, 2), overlay.result.notes], [[8.5, 10.5, 'o1'], [4.5, 6.5], []])
  assert.deepEqual(overlay.result.ids, ['y', 'low'])
  const magnet = await after('move', { item: 'm3', to: 1.7 })
  assert.deepEqual(magnet.p.segments.map(({ id }) => id), ['m1', 'm3', 'm2'])
  assert.match(magnet.result.notes[0], /nearest cut and starts at 2 s/)
  const track = await after('move', { item: 'z', track: 'Overlay 1', to: 7 })
  assert.deepEqual(place(track.p, 'z'), [7, 11, 'o1'])
  assert.deepEqual(place((await after('move', { item: 'y', track: 'o2', to: 6 })).p, 'y'), [6, 8, 'o2'])
  await assert.rejects(after('move', { item: 'low', track: 'a1' }), /cannot go to that track/)
  const by = await after('move', { item: 'y', by: '-3' })
  assert.deepEqual([place(by.p, 'y'), by.result.notes.length], [[2, 4, 'o1'], 1])
  assert.deepEqual((await after('move', { item: 'm1', swap: 'next' })).p.segments.map(({ id }) => id), ['m2', 'm1', 'm3'])
  await assert.rejects(after('move', { item: 'm1', swap: 'previous' }), /There is no previous shot/)
  await assert.rejects(after('move', { item: 'x', swap: 'next' }), /Only a shot on the main track/)
})

test('the order in which items are listed does not matter for a move', async () => {
  const same = async (item: string[], values: Values, p = example()) => {
    const [one, other] = await Promise.all([item, item.toReversed()].map((ids) => after('move', { item: ids, ...values }, structuredClone(p))))
    // A new track has another id each time.
    const plain = ({ tracks, ...rest }: Project) => JSON.stringify([tracks.map(({ kind }) => kind), rest]).replace(/[\da-f]{8}-[\da-f-]{27}/g, 'new')
    assert.equal(plain(one.p), plain(other.p))
    assert.deepEqual([one.result.ids, other.result.ids], [item, item.toReversed()])
    return one.p
  }
  const starts = (p: Project, ...ids: string[]) => ids.map((id) => place(p, id)[0])
  assert.deepEqual(starts(await same(['y', 'high'], { to: 6 }), 'y', 'high'), [6, 7])
  assert.deepEqual(starts(await same(['y', 'high'], { to: 6 }, example(false)), 'y', 'high'), [6, 7])
  // The magnet puts m2 at 0, and the title that begins 3 seconds later goes along.
  assert.deepEqual(starts(await same(['m2', 'high'], { to: 0.4 }), 'm2', 'high'), [0, 3])
  assert.deepEqual(starts(await same(['m3', 'high'], { to: 10 }, example(false)), 'm3', 'high'), [10, 10])
  const track = await same(['x', 'y'], { track: 'o2', to: 6 })
  assert.deepEqual([place(track, 'x'), place(track, 'y')], [[6, 8, 'o2'], [10, 12, 'o2']])
  // The earliest item goes to the track, and the other one is as many tracks further.
  const both = await same(['z', 'y'], { track: 'o1', to: 7 }, { ...example(), overlays: [shot('z', 1, 3, { track: 'o2' }), shot('y', 4, 6, { track: 'o2' })] })
  assert.deepEqual([place(both, 'z'), place(both, 'y')], [[7, 9, 'o1'], [10, 12, 'o1']])
})

test('a move that would put an item before 0 is refused and changes nothing', async () => {
  // Two overlays of which one goes into the main track, at a cut before it.
  const steps = { ...example(), overlays: [shot('x', 1.9, 3, { track: 'o2' }), shot('y', 2.4, 4, { track: 'o1' })], follow: { text: false, audio: false, overlay: false } }
  const down = { ...steps, segments: [shot('m1', 0, 5)], duration: 5 }
  const refusals: [Project, Values, string][] = [
    [example(), { item: ['y', 'low'], by: -1 }, 'Item low would start 1 s before the timeline, so nothing was moved.'],
    [example(false), { item: ['s1', 's2'], by: -1.5 }, 'Item s1 would start 0.5 s before the timeline, so nothing was moved.'],
    // A neighbour would have stopped it earlier.
    [example(), { item: 'y', by: -4.5 }, 'Item y would start 0.5 s before the timeline, so nothing was moved.'],
    // The magnet takes the shot to the cut at 0, which is 2 seconds, and the title begins at 1.5.
    [{ ...example(), texts: [title('early', 1.5, 3, 't1')] }, { item: ['m2', 'early'], to: 0.4 }, 'Item early would start 0.5 s before the timeline, so nothing was moved.'],
    [down, { item: ['x', 'y'], track: 'down' }, 'Item x would start 0.5 s before the timeline, so nothing was moved.'],
  ]
  for (const [p, values, message] of refusals) {
    const { session, saved } = opened(p)
    await session.run('project set', { fps: 25 })
    await session.run('project set', { fps: 60 })
    await session.run('undo')
    await settled()
    const { project, revision, canUndo, canRedo } = session, records = saved.length
    const error = await session.run('move', values, 'command').then(() => undefined, (one: Error) => one)
    assert.deepEqual([error?.message, failure('move', error, false).code], [message, 1])
    await settled()
    assert.ok(session.project === project)
    assert.deepEqual([session.revision, session.canUndo, session.canRedo, saved.length], [revision, canUndo, canRedo, records])
  }
  await assert.rejects(after('move', { item: ['m2', 'y'], by: -5 }), /Turn off the main track magnet/)
  // Exactly 0 is allowed.
  assert.deepEqual(place((await after('move', { item: ['y', 'z'], by: -1 }, { ...example(), overlays: example().overlays!.slice(1) })).p, 'z'), [0, 4, 'o2'])
  assert.deepEqual(place((await after('move', { item: ['m2', 'high'], to: 0 })).p, 'high').slice(0, 2), [3, 6])
})

const spacing = 'The main track magnet is on, so the moved shots now stand side by side and their spacing was not kept.'
/** Three shots of which the first is very short, and nothing else. */
const uneven = (): Project => ({ ...example(), segments: [shot('m1', 0, 0.5), shot('m2', 0.5, 5), shot('m3', 5, 9)], overlays: [], texts: [], audio: [] })

test('a move says when the magnet did not keep the spacing', async () => {
  const { p, result } = await after('move', { item: ['m1', 'm3'], to: 4.5 }, uneven())
  assert.deepEqual(['m2', 'm1', 'm3'].map((id) => place(p, id)[0]), [0, 4.5, 5])
  assert.deepEqual(result.notes, [spacing])
  const down = await after('move', { item: ['x', 'y'], track: 'down' }, { ...uneven(), overlays: [shot('x', 1, 2, { track: 'o1' }), shot('y', 4, 6, { track: 'o1' })] })
  assert.deepEqual([place(down.p, 'x')[2], place(down.p, 'y')[2], place(down.p, 'y')[0] - place(down.p, 'x')[0]], [undefined, undefined, 1])
  assert.deepEqual(down.result.notes, [spacing])
})

test('a move of several shots says where the first one starts', async () => {
  const { p, result } = await after('move', { item: ['m1', 'm3'], to: 1 }, uneven())
  assert.deepEqual(['m1', 'm3'].map((id) => place(p, id)[0]), [0, 0.5])
  assert.deepEqual(result.notes, ['The main track magnet is on, so the shots went in at the nearest cut and the first starts at 0 s.', spacing])
})

test('a move says when nothing moved because the shots already stand at the nearest cut', async () => {
  const nothing = (which: string) => `Nothing was moved, the other chosen items included: the main track magnet is on, and the cut nearest to 4 s, where the ${which} would go, is where it already stands.`
  const over = { overlays: [shot('x', 1, 3, { track: 'o1' })], texts: [], audio: [], tracks: [track('main', 'main'), track('o1', 'overlay')] }
  for (const [segments, note] of [
    [[shot('m1', 0, 5), shot('m2', 5, 9)], nothing('shot')],
    [[shot('m1', 0, 5), shot('m2', 5, 7), shot('m3', 7, 9)], nothing('first shot')],
  ] as const) {
    const start = { ...example(), ...over, segments: [...segments] }, item = ['x', ...segments.slice(1).map(({ id }) => id)]
    const { p, result } = await after('move', { item, to: 0 }, start)
    assert.deepEqual(item.map((id) => place(p, id)), item.map((id) => place(start, id)))
    assert.deepEqual([result.changed, result.notes], [false, [note]])
  }
})

test('add takes a part of a source to the end, to the nearest cut, to a free place or above', async () => {
  const end = await after('add', { media: 'video', from: 1, to: 3 })
  assert.deepEqual([place(end.p, end.result.ids[0]), end.p.segments.at(-1)!.offset], [[9, 11, undefined], 1])
  const cut = await after('add', { media: 'video', at: 1.9, to: 1 })
  assert.deepEqual([place(cut.p, cut.result.ids[0]), place(cut.p, 'm2')], [[2, 3, undefined], [3, 6, undefined]])
  assert.match(cut.result.notes[0], /nearest cut and starts at 2 s/)
  const free = await after('add', { media: 'photo', at: 12, to: 2 }, example(false))
  assert.deepEqual([place(free.p, free.result.ids[0]), free.result.notes], [[12, 14, undefined], []])
  const above = await after('add', { media: 'video', overlay: true, at: 7, from: 1, to: 4 })
  assert.deepEqual(place(above.p, above.result.ids[0]).slice(0, 2), [7, 9])
  assert.match(above.result.notes[0], /ends with the project at 9 s/)
  await assert.rejects(after('add', { media: 'photo', from: 1 }), refusal(2, /only --to/))
  await assert.rejects(after('add', { media: 'video', to: 5 }), refusal(2, /4 s long/))
  await assert.rejects(after('add', { media: 'video', from: 3, to: 2 }), refusal(2, /after --from/))
})

test('settings of one command are one step, and a name is none', async () => {
  const { p, session } = await after('project set', { ratio: '9:16', fps: 25, stillSeconds: 3 })
  assert.deepEqual([p.ratio, p.fps, p.stillSeconds, session.revision], ['9:16', 25, 3, 1])
  await session.run('project rename', { name: 'New' }, 'command')
  assert.deepEqual([session.project.name, session.revision], ['New', 2])
  await session.run('undo', {}, 'command')
  assert.deepEqual([session.project.name, session.project.fps, session.canUndo, session.revision], ['New', undefined, false, 3])
  await session.run('redo', {}, 'command')
  assert.deepEqual([session.project.fps, session.revision], [25, 4])
})

test('a command that changes nothing makes no step and saves nothing', async () => {
  const { session, saved } = opened({ ...example(), ratio: '16:9' })
  await settled()
  const { project } = session
  for (const [name, values] of [['project set', { ratio: '16:9' }], ['move', { item: 'y', to: 4 }], ['project rename', { name: 'Example' }], ['state', {}]] as [string, Values][])
    assert.equal((await session.run(name, values, 'command')).changed, false, name)
  await settled()
  assert.deepEqual([session.project === project, session.revision, session.canUndo, saved.length], [true, 0, false, 1])
})

test('a locked item is refused by a rule, and the result is there before the promise', async () => {
  const { session } = opened(updateItems(example(), ['m2'], (item) => ({ ...item, locked: true })))
  await assert.rejects(session.run('delete', { item: 'm2' }), (error) => !(error instanceof CommandError) && (error as Error).message === 'Unlock the shot or video track first.')
  let told = 0
  const promise = session.run('delete', { item: 'x' }, 'person', ({ revision }) => (told = revision))
  assert.deepEqual([told, session.revision], [1, 1])
  await promise
})

/** Holds an import back, as if the files took long to read. */
function slowImport(t: { after: (done: () => void) => void }) {
  const entry = find('import'), { load } = entry
  let ready = () => {}
  const read = new Promise<void>((done) => (ready = done))
  entry.load = async () => {
    await read
    return { media: [clip('new', 'video', 3)], cues: [title('cue', 0, 1, '')].map(({ track: _, ...cue }) => cue), problems: [], songs: 0 }
  }
  t.after(() => (entry.load = load))
  return ready
}
test('an edit of the person while a command reads its files stays, as a step of its own', async (t) => {
  const ready = slowImport(t), { session, saved } = opened()
  const importing = session.run('import', { files: [new File(['x'], 'new.mp4')] }, 'command')
  session.edit(session.project, { ...session.project, background: 'person' })
  ready()
  const { ids, changed } = await importing
  assert.deepEqual([changed, ids.length, session.revision], [true, 2, 2])
  assert.deepEqual([session.project.background, session.project.segments.length, session.project.clips.length], ['person', 4, 3])
  await settled()
  assert.equal(saved.at(-1)!.revision, 2)
  await session.run('undo')
  assert.deepEqual([session.project.background, session.project.segments.length], ['person', 3])
  await session.run('undo')
  assert.deepEqual([session.project.background, session.canUndo], [undefined, false])
})

test('a command that ends its reading after another project was opened changes nothing', async (t) => {
  const ready = slowImport(t), { session, saved } = opened()
  const importing = session.run('import', { files: [new File(['x'], 'new.mp4')] }, 'command')
  session.open({ ...example(), id: 'project-2' }, 4)
  await settled()
  const { project } = session, records = saved.length
  ready()
  await assert.rejects(importing, refusal(4, 'Another project was opened meanwhile, so nothing was changed.'))
  await settled()
  assert.deepEqual([session.project === project, session.revision, session.canUndo, saved.length], [true, 4, false, records])
})

test('only the values of file parameters have to be files', async () => {
  const entry: Command = {
    name: 'title from', about: 'Reads a title.', examples: [], changes: true,
    parameters: [{ name: 'title-file', type: 'file', about: 'The file.' }, { name: 'note', type: 'text', about: 'A note.' }],
    load: ({ titleFile, note }) => Promise.resolve([titleFile.name, note]),
  }
  assert.deepEqual(await load(entry, { titleFile: new File([], 'a.txt'), note: 'text' }), ['a.txt', 'text'])
  assert.throws(() => load(entry, { titleFile: 'a.txt', note: 'text' }), refusal(5, 'a.txt was not read.'))
})

test('import with --media-only puts nothing on the timeline, and refuses music and captions', async (t) => {
  for (const file of ['song.mp3', 'words.srt'])
    await assert.rejects(after('import', { files: [new File(['x'], file)], mediaOnly: true }), refusal(2, /Only videos and pictures/))
  slowImport(t)()
  const { p, result } = await after('import', { files: [new File(['x'], 'new.mp4')], mediaOnly: true })
  assert.deepEqual([p.segments.length, p.clips.length, result.ids], [3, 3, ['new']])
})

const ownFile = { files: [new File(['x'], 'new.mp4')] }
/** Imports a video and says whether it took the place of the sample. If not, nothing may be gone and the name has to stay. */
async function replaced(session: Session) {
  const { name, clips, segments, song } = session.project, { notes } = await session.run('import', ownFile), p = session.project
  if (notes.some((note) => note.includes('Sample footage replaced'))) {
    assert.deepEqual([p.clips.map(({ id }) => id), p.segments.length, p.name, p.song], [['new'], 1, 'My edit', null])
    return true
  }
  assert.deepEqual([p.name, p.clips.slice(0, -1), p.segments.slice(0, segments.length), p.song], [name, clips, segments, song])
  assert.deepEqual([p.clips.at(-1)!.id, p.segments.at(-1)!.clipId, p.segments.length], ['new', 'new', segments.length + 1])
  return false
}
const edit = (change: (p: Project) => Partial<Project>) => (session: Session) => void session.edit(session.project, { ...session.project, ...change(session.project) })

test('own footage takes the place of the untouched sample, also after playing and selecting, and after it was stored', async (t) => {
  slowImport(t)()
  const { session, at } = opened(sample())
  Object.assign(at, { time: 5, ids: [session.project.segments[1].id] })
  assert.equal(await replaced(session), true)
  const { song, ...stored } = sample(), again = { ...structuredClone(stored), song: { ...structuredClone(song!) } }
  assert.equal(await replaced(opened({ ...again, activeSequence: { id: 'main', name: 'Timeline 1', playhead: 3, index: 0 } }).session), true)
})

const changes: [string, (session: Session) => unknown][] = [
  ['a new name', (session) => session.run('project rename', { name: 'My trip' })],
  ['a split', (session) => session.run('split', { all: true, at: 1 })],
  ['a trim', (session) => session.run('trim', { item: session.project.segments[0].id, end: 1 })],
  ['another order', (session) => session.run('move', { item: session.project.segments[0].id, swap: 'next' })],
  ['a shot less', (session) => session.run('delete', { item: session.project.segments[0].id })],
  ['a source less', (session) => session.run('media remove', { media: session.project.clips[0].id })],
  ['a locked track', edit(({ tracks }) => ({ tracks: tracks.map((one) => ({ ...one, muted: true })) }))],
  ['a title', edit(({ texts }) => ({ texts: [...(texts ?? []), title('t', 0, 1, '')] }))],
  ['a sound', edit(() => ({ audio: [sound('s', 0, 1, '')] }))],
  ['quieter music', edit(() => ({ musicMix: { volume: 0.5, fadeIn: 0, fadeOut: 0 } as Project['musicMix'] }))],
  ['no music', edit(({ segments }) => ({ song: null, beats: [], duration: segments.at(-1)!.end }))],
  ['own music', edit(({ song }) => ({ song: { ...song!, file: new File(['x'], 'own.wav') } }))],
  ['a marker', edit(() => ({ markers: [2] }))],
  ['another beat', edit(({ beats }) => ({ beats: beats.slice(1) }))],
  ['a guide', edit(() => ({ guides: [{ id: 'g', axis: 'x', at: 0.5 }] }))],
  ['another shape', (session) => session.run('project set', { ratio: '9:16' })],
  ['another frame rate', (session) => session.run('project set', { fps: 60 })],
  ['another timeline name', edit(() => ({ activeSequence: { id: 'main', name: 'Mine', playhead: 0, index: 0 } }))],
]
for (const [what, change] of changes)
  test(`own footage is added to a sample with ${what}, also after it was opened again`, async (t) => {
    slowImport(t)()
    const { session } = opened(sample())
    await change(session)
    const changed = session.project
    assert.equal(await replaced(session), false)
    assert.equal(await replaced(opened(changed).session), false)
  })

test('a sample is untouched again once everything is taken back', async (t) => {
  slowImport(t)()
  const { session } = opened(sample())
  await session.run('project rename', { name: 'My trip' })
  await session.run('split', { all: true, at: 1 })
  const { segments } = session.project
  assert.equal(await replaced(session), false)
  await session.run('undo')
  assert.deepEqual([session.project.name, session.project.segments, session.project.clips.length], ['My trip', segments, 4])
  await session.run('undo')
  // Undo does not take a name back.
  assert.equal(await replaced(session), false)
  await session.run('undo')
  await session.run('project rename', { name: 'Teton Sunrise' })
  await session.run('project set', { fps: 60 })
  await session.run('project set', { fps: 30 })
  assert.equal(await replaced(session), true)
  await session.run('undo')
  // The import gave the name that undo leaves, and nobody changed anything.
  assert.deepEqual([session.project.name, session.project.clips.length], ['My edit', 4])
  assert.equal(await replaced(session), true)
})

test('a click from an old render does not take back what a command did', async () => {
  const { session } = opened(), old = session.project
  await session.run('split', { item: 'm2', at: 3 }, 'command')
  assert.throws(() => session.edit(old, { ...old, background: 'late' }), { message: 'A command changed the project. Try again.' })
  assert.equal(session.project.segments.length, 4)
  // A button that runs a command works on the project as it is now.
  await session.run('delete', { item: 'x' }, 'person')
  assert.deepEqual([session.project.segments.length, session.project.overlays!.length], [4, 2])
})

test('a command during a drag is a step of its own, and undo gives each step back alone', async () => {
  const { session } = opened()
  const drag = (name: string) => session.edit(session.project, { ...session.project, background: name })
  assert.equal(session.busy, false)
  session.startGesture()
  assert.equal(session.busy, true)
  drag('1')
  drag('2')
  await session.run('split', { item: 'm2', at: 3 }, 'command')
  assert.equal(session.busy, true)
  drag('3')
  drag('4')
  session.endGesture()
  assert.equal(session.busy, false)
  const seen: unknown[] = [[session.project.background, session.project.segments.length]]
  while (session.canUndo) {
    await session.run('undo')
    seen.push([session.project.background, session.project.segments.length])
  }
  assert.deepEqual(seen, [['4', 4], ['2', 4], ['2', 3], [undefined, 3]])
})

test('a change says who made it, and a command does not ask for the switches of a playback', async () => {
  const { session } = opened()
  let asked = 0
  session.view = { cursor: () => ({ time: 8, ids: ['m3'] }), cuts: () => void asked++ }
  for (const origin of ['command', 'person'] as Origin[]) {
    await session.run('split', { all: true, at: origin === 'command' ? 1 : 6 }, origin)
    assert.equal(session.origin, origin)
  }
  assert.equal(asked, 1)
})

test('the state is the same before and after a refused command', async () => {
  const { session } = opened(), before = JSON.stringify(stateOf(session.project, session.revision))
  await assert.rejects(session.run('trim', { item: 'm1', end: 0.0001 }))
  assert.equal(JSON.stringify(stateOf(session.project, session.revision)), before)
  assert.equal(new Set(commands.map(({ name }) => name)).size, commands.length)
  mock.reset()
})
