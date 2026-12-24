import assert from 'node:assert/strict'
import { test } from 'node:test'
import { duplicateItems, copyItems, pasteItems } from '../src/clipboard'
import { checkDepth, followCompound, footage, opened, outside, usedClips } from '../src/compounds'
import { patchShot, timed, withEnds } from '../src/editing'
import { moveCut, splitItem, trimEdge, trimTo } from '../src/items'
import type { Clip, Segment, Track } from '../src/model'
import { packageProject, unpackProject } from '../src/portable'
import { blank, emptyAnalysis, recut, type Media, type Project, type Sequence, type TimelineData } from '../src/project'
import {
  currentSequence, deleteSequence, duplicateSequence, renameSequence, sequenceList, switchSequence, timelineData, usesClipInOtherSequence,
} from '../src/sequences'
import { createTemplate } from '../src/templates'

const media = (id: string, kind: Clip['kind'], duration: number, more: Partial<Media> = {}): Media =>
  ({ id, kind, duration, name: id, url: 'blob:' + id, thumb: '', width: 640, height: 360, ...more })
const shot = (id: string, clipId: string, start: number, end: number, more: Partial<Segment> = {}): Segment =>
  ({ id, clipId, start, end, offset: 0, locked: false, ...more })
const track = (id: string, kind: Track['kind'], more: Partial<Track> = {}): Track => ({ id, kind, ...more })
const compound = (id: string, duration: number): Media =>
  ({ id, kind: 'compound', sequence: 's-' + id, name: id, duration, url: '', thumb: '', width: 1280, height: 720 })
const sequence = (id: string, timeline: Partial<TimelineData>, more: Partial<Sequence> = {}): Sequence =>
  ({ id: 's-' + id, name: id, playhead: 0, compound: true, timeline: timelineData(timed({ ...blank(), ...timeline })), ...more })

/** Main: a photo, the whole compound A, half of it at double speed, and a photo. A holds a video and the compound B. */
function example(more: Partial<Project> = {}): Project {
  return timed({
    ...blank(), id: 'p',
    clips: [media('video', 'video', 4), media('photo', 'image', 5), media('hidden', 'image', 5), compound('A', 6), compound('B', 2)],
    tracks: [track('main', 'main'), track('o1', 'overlay'), track('t1', 'title')],
    segments: [shot('p1', 'photo', 0, 2), shot('a1', 'A', 2, 8), shot('a2', 'A', 8, 9, { offset: 4, speed: 2 }), shot('p2', 'photo', 9, 11)],
    overlays: [shot('a3', 'A', 1, 4, { track: 'o1', offset: 1 })],
    texts: [{ id: 'late', kind: 'title', text: 'late', start: 9.5, end: 10, track: 't1' }],
    activeSequence: { id: 'main', name: 'Timeline 1', playhead: 0, index: 0 },
    otherSequences: [
      sequence('A', { segments: [shot('v', 'video', 0, 4), shot('b', 'B', 4, 6)] }),
      sequence('B', { segments: [shot('h', 'hidden', 0, 2)] }),
    ],
    ...more,
  })
}
/** Opens a timeline by its id, as the editor does without a way back. */
const inside = (p: Project, id: string) => switchSequence(p, id, 0)
const spans = (list: Segment[] | undefined) => list?.map(({ id, start, end }) => [id, +start.toFixed(4), +end.toFixed(4)])
const change = (p: Project, segments: Segment[]) => followCompound(p, timed({ ...p, segments }))

test('compound timelines and clips stay out of the lists, and count what they use', () => {
  const p = example()
  assert.deepEqual(sequenceList(p).map(({ name }) => name), ['Timeline 1'])
  assert.deepEqual(footage(p).map(({ id }) => id), ['video', 'photo', 'hidden'])
  assert.equal(usesClipInOtherSequence(p, 'hidden'), true)
  assert.equal(usesClipInOtherSequence(p, 'photo'), false)
  assert.deepEqual([...usedClips(p)].sort(), ['A', 'B', 'hidden', 'photo', 'video'])
  assert.deepEqual(createTemplate({ id: 'x', name: 'x', ratio: '1:1', poster: 1, description: '', background: '', lengths: [1, 1, 1, 1], visual: {}, transition: 'cut', title: { text: '' } } as never, p).segments.map((s) => s.clipId), ['video', 'photo', 'hidden', 'video'])
  // Without the shots the timelines stay in memory, but their media is free.
  const bare = { ...p, segments: [], overlays: [] }
  assert.equal(usesClipInOtherSequence(bare, 'hidden'), false)
  assert.equal(bare.otherSequences?.length, 2)
  const clean = opened(bare)
  assert.deepEqual([clean.otherSequences, clean.clips.map(({ id }) => id)], [[], ['video', 'photo', 'hidden']])
  assert.equal(opened(p), p)
})

test('deleting and duplicating a timeline leaves the compounds of the others alone', () => {
  const p = example()
  assert.equal(deleteSequence(p), p)
  const copy = duplicateSequence(p, 'Second', 0)
  const [a] = copy.segments.filter(({ id }) => id === 'a1')
  assert.notEqual(a.clipId, 'A')
  assert.equal(copy.segments.find(({ id }) => id === 'a2')!.clipId, a.clipId)
  assert.deepEqual(sequenceList(copy).map(({ name }) => name), ['Timeline 1', 'Second'])
  const back = deleteSequence(copy)
  assert.equal(currentSequence(back).id, 'main')
  assert.deepEqual(back.segments, p.segments)
  const kept = opened(back)
  assert.deepEqual([kept.otherSequences?.map(({ id }) => id), currentSequence(kept).index], [['s-A', 's-B'], 0])
})

test('the timelines before the open one are counted again when unused ones go', () => {
  const p = example()
  const second = duplicateSequence(p, 'Second', 3)
  const only = { ...second, segments: [], overlays: [], otherSequences: second.otherSequences!.map((one) => (one.compound ? one : { ...one, timeline: { ...one.timeline, segments: [], overlays: [] } })) }
  const clean = opened(only)
  assert.deepEqual([currentSequence(clean).name, currentSequence(clean).index, clean.otherSequences?.length], ['Second', 1, 1])
  assert.deepEqual(sequenceList(clean).map(({ name }) => name), ['Timeline 1', 'Second'])
})

test('the clip and its whole shots take a new length, in every timeline and at every depth', () => {
  const p = inside(example(), 's-B')
  const { project: longer } = change(p, [shot('h', 'hidden', 0, 3)])
  assert.deepEqual(longer.clips.slice(3).map(({ duration }) => duration), [7, 3])
  const outer = switchSequence(longer, 'main', 0)
  assert.deepEqual(spans(outer.segments), [['p1', 0, 2], ['a1', 2, 9], ['a2', 9, 10], ['p2', 10, 12]])
  assert.deepEqual(outer.texts!.map(({ start }) => start), [10.5])
  assert.deepEqual(spans(outer.overlays), [['a3', 1, 4]])
  assert.equal(outer.duration, 12)
  assert.deepEqual(spans(longer.otherSequences!.find(({ id }) => id === 's-A')!.timeline.segments), [['v', 0, 4], ['b', 4, 7]])
})

test('shots that reach past a shorter end are shortened, and removed when nothing is left', () => {
  const p = inside(example(), 's-A')
  const { project } = change(p, [shot('v', 'video', 0, 3)])
  let outer = switchSequence(project, 'main', 0)
  assert.deepEqual(spans(outer.segments), [['p1', 0, 2], ['a1', 2, 5], ['p2', 5, 7]])
  assert.deepEqual(spans(outer.overlays), [['a3', 1, 3]])
  assert.deepEqual(outer.texts!.map(({ start }) => start), [5.5])
  outer = switchSequence(change(p, []).project, 'main', 0)
  assert.deepEqual([spans(outer.segments), outer.overlays], [[['p1', 0, 2], ['p2', 2, 4]], []])
  // A title over a removed shot goes with it.
  const titled = example({ texts: [{ id: 'on', kind: 'title', text: 'on', start: 8.2, end: 8.5, track: 't1' }] })
  const gone = change(inside(titled, 's-A'), [shot('v', 'video', 0, 3)])
  assert.deepEqual([gone.removed, switchSequence(gone.project, 'main', 0).texts], [1, []])
})

test('a lock outside refuses a new length', () => {
  const lock = (more: Partial<Project>) => () => change(inside(example(more), 's-A'), [shot('v', 'video', 0, 3)])
  const p = example()
  const segments = (id: string) => p.segments.map((s) => (s.id === id ? { ...s, locked: true } : s))
  assert.throws(lock({ segments: segments('a1') }), /Unlock this shot first/)
  assert.throws(lock({ segments: segments('p2') }), /Unlock later shots before shifting their timing/)
  assert.throws(lock({ tracks: [track('main', 'main', { locked: true }), ...p.tracks.slice(1)] }), /Unlock the video track first/)
  assert.throws(lock({ tracks: [p.tracks[0], track('o1', 'overlay', { locked: true }), p.tracks[2]] }), /Unlock the track first/)
  // An edit that keeps the length goes through.
  assert.doesNotThrow(() => change(inside(example({ segments: segments('a1') }), 's-A'), [shot('v', 'video', 0, 2), shot('b', 'B', 2, 4), shot('w', 'photo', 4, 6)]))
})

test('ratio, resolution and name of the timeline reach the clip', () => {
  const p = inside(example(), 's-A')
  const next = followCompound(p, renameSequence({ ...p, ratio: '9:16', resolution: 1080 }, 'Intro')).project
  const { name, width, height, duration } = next.clips[3]
  assert.deepEqual([name, width, height, duration], ['Intro', 1080, 1920, 6])
  assert.equal(followCompound(p, { ...p, beats: [] }).project.clips, p.clips)
})

test('a used angle cannot lose its track', () => {
  const p = example({
    segments: [shot('m', 'A', 0, 4, { angle: 'x' })], overlays: [],
    otherSequences: [sequence('A', { tracks: [track('main', 'main'), track('x', 'overlay'), track('y', 'overlay'), track('z', 'overlay')], overlays: [shot('1', 'video', 0, 4, { track: 'x' }), shot('2', 'video', 0, 4, { track: 'y' }), shot('3', 'video', 0, 4, { track: 'z' })] }, { multicam: { sound: 'y' } })],
    clips: [media('video', 'video', 4), compound('A', 4)],
  })
  const open = inside(p, 's-A')
  const without = (id: string) => () => followCompound(open, { ...open, tracks: open.tracks.filter((t) => t.id !== id), overlays: open.overlays!.filter((o) => o.track !== id) })
  assert.throws(without('x'), /^Error: This angle is used on the timeline\.$/)
  assert.doesNotThrow(without('z'))
})

test('a compound never repeats: trims, cuts and lengths stop at the ends of its timeline', () => {
  const p = example({ magnet: false, segments: [shot('p1', 'photo', 0, 2), shot('a', 'A', 2, 5, { offset: 1 }), shot('p2', 'photo', 5, 20)], overlays: [shot('o', 'A', 10, 12, { offset: 1, speed: 2, track: 'o1' })] })
  const [, a] = p.segments, [o] = p.overlays!
  assert.deepEqual(spans(patchShot(p, o, { end: 40 }).overlays), [['o', 10, 12.5]])
  assert.deepEqual(spans(trimEdge(p, o, 'end', 30).overlays), [['o', 10, 12.5]])
  const early = trimEdge(p, o, 'start', 3).overlays![0]
  assert.deepEqual([early.start, early.offset], [9.5, 0])
  assert.deepEqual(spans(moveCut(p, 1, 19).segments), [['p1', 0, 2], ['a', 2, 7], ['p2', 7, 20]])
  assert.deepEqual(spans(moveCut(p, 0, 0.5).segments), [['p1', 0, 1], ['a', 1, 5], ['p2', 5, 20]])
  assert.equal(withEnds(p, a, 0, 5).offset, 0)
  assert.equal(trimTo(p, a, 'start', 4).segments[1].offset, 3)
  const { project, right } = splitItem(p, a, 3)
  assert.deepEqual([right.clipId, right.offset, project.clips === p.clips], ['A', 2, true])
})

test('copies have their own timelines, also two levels down and in another timeline', () => {
  const p = example()
  const twice = duplicateItems(p, ['a1', 'a2'], 0).project
  const copies = twice.segments.filter(({ clipId }) => !['A', 'photo'].includes(clipId))
  assert.equal(copies.length, 2)
  assert.equal(copies[0].clipId, copies[1].clipId)
  const clip = twice.clips.find(({ id }) => id === copies[0].clipId)!
  const own = twice.otherSequences!.find(({ id }) => id === clip.sequence)!
  assert.equal(own.name, clip.name)
  assert.ok(!['A', 'B'].includes(own.timeline.segments[1].clipId))
  assert.equal(new Set(twice.clips.map(({ name }) => name)).size, twice.clips.length)
  // The copy is of the moment it was made, whatever happened to the original.
  const copied = copyItems(p, ['a1'])
  const shorter = switchSequence(change(inside(p, 's-A'), [shot('v', 'video', 0, 3)]).project, 'main', 0)
  const pasted = pasteItems(shorter, copied, { time: 0 }).project
  assert.equal(pasted.segments.at(-1)!.end - pasted.segments.at(-1)!.start, 6)
  const fresh = pasted.clips.find(({ id }) => id === pasted.segments.at(-1)!.clipId)!
  assert.equal(fresh.duration, 6)
  assert.throws(() => pasteItems({ ...p, clips: p.clips.filter(({ id }) => id !== 'hidden') }, copied, { time: 0 }), /The copied source is no longer in this project/)
})

test('compounds can be four levels deep', () => {
  const chain = (levels: number) => example({
    clips: [media('photo', 'image', 5), ...Array.from({ length: levels }, (_, i) => compound('c' + i, 1))],
    segments: [shot('s', 'c0', 0, 1)], overlays: [], texts: [],
    otherSequences: Array.from({ length: levels }, (_, i) => sequence('c' + i, { segments: [shot('s', i + 1 < levels ? 'c' + (i + 1) : 'photo', 0, 1)] })),
  })
  assert.doesNotThrow(() => checkDepth(chain(4)))
  assert.throws(() => checkDepth(chain(5)), /^Error: Compound clips can be nested up to 4 levels\.$/)
  // The copy goes one level too deep where it is pasted.
  const deep = chain(4)
  assert.throws(() => pasteItems(inside(deep, 's-c0'), copyItems(deep, ['s']), { time: 0 }), /up to 4 levels/)
})

test('Beat Cut keeps compounds in place and never uses them as footage', () => {
  const song = { name: 'song', buffer: { duration: 11 } as AudioBuffer, analysis: { ...emptyAnalysis, beats: Array.from({ length: 11 }, (_, time) => ({ time, strength: 1 })) } }
  const p = example({ song, beats: song.analysis.beats })
  const cut = recut({ ...p, options: { ...p.options, every: 1 } })
  assert.deepEqual(cut.segments.filter(({ clipId }) => clipId === 'A'), p.segments.slice(1, 3))
  assert.ok(cut.segments.length > 4 && cut.segments.every(({ clipId }) => clipId !== 'B'))
  assert.equal(recut({ ...p, clips: p.clips.slice(3) }).segments, p.segments)
})

test('a project is saved and opened from the outer timeline', () => {
  const p = example()
  const a = switchSequence(p, 's-A', 3)
  const active = { ...currentSequence(a), playhead: 1, path: [{ sequence: 'main', shot: 'a1' }] }
  const out = outside({ ...a, activeSequence: active })
  assert.deepEqual([currentSequence(out).id, currentSequence(out).playhead, out.segments], ['main', 3, p.segments])
  assert.equal(outside(p), p)
  // Without the way back, the timeline that shows it opens.
  assert.equal(currentSequence(outside(a)).id, 'main')
})

async function manifestOf(packed: Blob) {
  const length = new DataView(await packed.slice(8, 12).arrayBuffer()).getUint32(0)
  return { manifest: JSON.parse(await packed.slice(12, 12 + length).text()), rest: packed.slice(12 + length) }
}
function repack(manifest: unknown, rest: Blob) {
  const data = new TextEncoder().encode(JSON.stringify(manifest)), size = new DataView(new ArrayBuffer(4))
  size.setUint32(0, data.length)
  return new Blob(['MattCut1', size, data, rest])
}

test('files keep compounds and multicamera clips, and damaged ones are refused', async (t) => {
  const stubs = {
    Image: class { src = ''; width = 640; height = 360; async decode() {} },
    document: { createElement: () => ({ getContext: () => ({ drawImage() {} }), toDataURL: () => '' }) },
  }
  for (const [key, value] of Object.entries(stubs)) {
    const original = Object.getOwnPropertyDescriptor(globalThis, key)
    Object.defineProperty(globalThis, key, { configurable: true, writable: true, value })
    t.after(() => (original ? Object.defineProperty(globalThis, key, original) : Reflect.deleteProperty(globalThis, key)))
  }
  const file = (name: string) => new File([name], name + '.png', { type: 'image/png' })
  const p = example({
    clips: [media('photo', 'image', 5, { file: file('photo') }), compound('A', 6), compound('B', 2), compound('unused', 1)],
    segments: [shot('p1', 'photo', 0, 2), shot('a1', 'A', 2, 5), shot('a2', 'A', 5, 8, { offset: 3 }), shot('b1', 'B', 8, 9, { angle: 'x' }), shot('b2', 'B', 9, 10, { angle: 'y', offset: 1 })],
    overlays: [], texts: [],
    otherSequences: [
      sequence('A', { segments: [shot('v', 'photo', 0, 4), shot('b', 'B', 4, 6, { angle: 'x' })] }),
      sequence('B', { tracks: [track('main', 'main'), track('x', 'overlay'), track('y', 'overlay')], overlays: [shot('1', 'photo', 0, 2, { track: 'x' }), shot('2', 'photo', 0, 2, { track: 'y' })] }, { multicam: { sound: 'y' } }),
      sequence('unused', { segments: [shot('gone', 'missing', 0, 1)] }),
    ],
  })
  const packed = await packageProject(p)
  const back = await unpackProject(packed)
  assert.deepEqual(back.segments, p.segments)
  assert.deepEqual(back.otherSequences!.map(({ id, name, compound, multicam }) => ({ id, name, compound, multicam })),
    [{ id: 's-A', name: 'A', compound: true, multicam: undefined }, { id: 's-B', name: 'B', compound: true, multicam: { sound: 'y' } }])
  assert.deepEqual(back.clips.slice(1), p.clips.slice(1, 3))
  assert.deepEqual(back.otherSequences![0].timeline.segments, p.otherSequences![0].timeline.segments)
  // From inside a compound the outer timeline is saved.
  assert.equal((await manifestOf(await packageProject(inside(p, 's-B')))).manifest.activeSequence.id, 'main')

  const { manifest, rest } = await manifestOf(packed)
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const broken: Record<string, (data: any) => void> = {
    'a cycle': (d) => { d.sequences[1].scene.overlays[0].clipId = 'A' },
    'a missing timeline': (d) => { d.clips[1].sequence = 's-none' },
    'a normal timeline': (d) => { delete d.sequences[0].compound },
    'another length': (d) => { d.clips[1].duration = 6.001 },
    'an unknown angle': (d) => { d.scene.segments[3].angle = 'z' },
    'the main track as angle': (d) => { d.scene.segments[3].angle = 'main' },
    'an angle without cameras': (d) => { d.scene.segments[1].angle = 'x' },
    'an angle on a photo': (d) => { d.scene.segments[0].angle = 'x' },
    'another sound': (d) => { d.sequences[1].multicam.sound = 'z' },
    'damaged cameras': (d) => { d.sequences[1].multicam = 'y' },
    'cameras on a normal timeline': (d) => { d.activeSequence.multicam = { sound: 'main' } },
    'a wrong mark': (d) => { d.sequences[0].compound = 1 },
    'an unknown kind': (d) => { d.clips[1].kind = 'movie' },
    'an old version': (d) => { d.formatVersion = 2 },
    'no normal timeline': (d) => { d.activeSequence.compound = true },
  }
  for (const [name, damage] of Object.entries(broken)) {
    const data = structuredClone(manifest)
    damage(data)
    await assert.rejects(unpackProject(repack(data, rest)), /unsupported format/, name)
  }
  const near = structuredClone(manifest)
  near.clips[1].duration = 6.00005
  assert.equal((await unpackProject(repack(near, rest))).clips[1].duration, 6)

  const deep = (levels: number) => ({
    ...manifest, sequences: Array.from({ length: levels }, (_, i) => ({ ...manifest.sequences[0], id: 's' + i, name: 'c' + i, scene: { ...manifest.sequences[0].scene, segments: [shot('s', i + 1 < levels ? 'c' + (i + 1) : 'photo', 0, 1)] } })),
    clips: [manifest.clips[0], ...Array.from({ length: levels }, (_, i) => ({ ...manifest.clips[1], id: 'c' + i, sequence: 's' + i, duration: 1 }))],
    scene: { ...manifest.scene, segments: [shot('s', 'c0', 0, 1)] },
  })
  assert.equal((await unpackProject(repack(deep(4), rest))).otherSequences!.length, 4)
  await assert.rejects(unpackProject(repack(deep(5), rest)), /unsupported format/)
})

