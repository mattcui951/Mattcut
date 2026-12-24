import assert from 'node:assert/strict'
import { test } from 'node:test'
import { duplicateItems, copyItems, pasteItems } from '../src/clipboard'
import { anglesOf, breakApart, checkDepth, followCompound, footage, leaveCompound, makeCompound, makeMulticam, openCompound, opened, outside, shownClips, thumbOf } from '../src/compounds'
import { patchShot, timed, withEnds } from '../src/editing'
import { moveCut, splitItem, trimEdge, trimTo } from '../src/items'
import type { Clip, Segment, Track } from '../src/model'
import { packageProject, unpackProject } from '../src/portable'
import { blank, emptyAnalysis, recut, type Media, type Project, type Sequence, type TimelineData } from '../src/project'
import {
  currentSequence, deleteSequence, duplicateSequence, renameSequence, sequenceList, switchSequence, timelineData, usesClipInOtherSequence,
} from '../src/sequences'
import { Composition, mediaLayers } from '../src/render-composition'
import { createTemplate } from '../src/templates'
import { settle } from '../src/tracks'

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
  assert.deepEqual([...shownClips(p)].sort(), ['A', 'B', 'hidden', 'photo', 'video'])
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


test('several items become one compound clip in their place', () => {
  const p = timed({
    ...blank(), fps: 25, resolution: 1080, ratio: '1:1', transition: 'dissolve', markers: [1], guides: [{ id: 'g', axis: 'x', at: 0.5 }], clips: [media('photo', 'image', 5), media('video', 'video', 9)],
    tracks: [track('main', 'main'), track('o1', 'overlay'), track('o2', 'overlay', { hidden: true }), track('t1', 'title'), track('a1', 'audio', { muted: true })],
    segments: [shot('a', 'photo', 0, 2), shot('b', 'video', 2, 4, { transition: 'dip', transitionDuration: 0.5 }), shot('c', 'photo', 4, 5), shot('d', 'photo', 5, 8)],
    overlays: [shot('o', 'photo', 2.5, 3, { track: 'o1', group: 'g' }), shot('late', 'photo', 6, 7, { track: 'o1' }), shot('h', 'video', 3, 5, { track: 'o2', group: 'g' })],
    texts: [{ id: 't', kind: 'title', text: 't', start: 2, end: 5, track: 't1' }],
  })
  const { project, id } = makeCompound(p, ['c', 'b', 'o', 'h', 't'])
  const made = project.segments[1], clip = project.clips.at(-1)!, inner = project.otherSequences!.at(-1)!
  assert.deepEqual(project.segments.map(({ id, start, end }) => [id, start, end]), [['a', 0, 2], [id, 2, 5], ['d', 5, 8]])
  assert.deepEqual([made.transition, made.transitionDuration, clip.name, clip.duration, clip.width, inner.name], ['dip', 0.5, 'Compound 1', 3, 1080, 'Compound 1'])
  assert.deepEqual([project.overlays!.map(({ id }) => id), project.texts], [['late'], []])
  const { timeline } = inner
  assert.deepEqual(spans(timeline.segments), [['b', 0, 2], ['c', 2, 3]])
  assert.equal(timeline.segments[0].transition, undefined)
  assert.deepEqual(timeline.overlays!.map(({ id, start, track, group }) => [id, start, track, group]), [['o', 0.5, 'o1', 'g'], ['h', 1, 'o2', 'g']])
  assert.deepEqual(timeline.tracks, [p.tracks[0], p.tracks[1], p.tracks[2], p.tracks[3]])
  assert.deepEqual([timeline.fps, timeline.resolution, timeline.ratio, timeline.transition, timeline.magnet, timeline.markers, timeline.guides], [25, 1080, '1:1', 'dissolve', true, undefined, undefined])
  assert.equal(makeCompound(project, ['d']).project.clips.at(-1)!.name, 'Compound 2')
})

test('what cannot become a compound says why', () => {
  const p = timed({
    ...blank(), clips: [media('photo', 'image', 5)], tracks: [track('main', 'main'), track('o1', 'overlay'), track('o2', 'overlay'), track('t1', 'title'), track('a1', 'audio')], magnet: false,
    segments: [shot('a', 'photo', 0, 2), shot('b', 'photo', 3, 4), shot('c', 'photo', 4, 5)],
    overlays: [shot('low', 'photo', 1, 2, { track: 'o1' }), shot('high', 'photo', 4, 5, { track: 'o2' }), shot('between', 'photo', 2, 3, { track: 'o2' })],
    texts: [{ id: 't', kind: 'title', text: 't', start: 1, end: 6, track: 't1' }],
    audio: [{ id: 's', name: 's', file: new File([], 's'), start: 0, end: 1, offset: 0, track: 'a1' }],
  })
  assert.throws(() => makeCompound(p, ['a', 'c']), /^Error: Select shots that follow each other\.$/)
  assert.throws(() => makeCompound(p, ['a', 'high']), /^Error: The selected items must lie within the time of the selected shots\.$/)
  assert.throws(() => makeCompound(p, ['s']), /^Error: Select at least one shot, overlay or text\.$/)
  // A gap stays inside, and turns the magnet off there.
  const gap = makeCompound({ ...p, magnet: true }, ['a', 'b'])
  assert.deepEqual([gap.project.segments[0].end, gap.project.otherSequences![0].timeline.magnet, spans(gap.project.otherSequences![0].timeline.segments)], [4, false, [['a', 0, 2], ['b', 3, 4]]])
  // Overlays go to the highest selected track, or above it when that is occupied.
  assert.deepEqual(makeCompound(p, ['between', 't']).project.overlays!.at(-1)!.track === 'o2', false)
  assert.equal(makeCompound(p, ['between']).project.overlays!.at(-1)!.track, 'o2')
  const both = makeCompound(p, ['low', 'between']).project
  assert.deepEqual([both.overlays!.at(-1)!.track, both.overlays!.at(-1)!.start, both.overlays!.at(-1)!.end], ['o2', 1, 3])
  const crowded = makeCompound(p, ['low', 'high']).project
  assert.deepEqual(crowded.tracks.map(({ kind }) => kind), ['main', 'overlay', 'overlay', 'overlay', 'title', 'audio'])
  assert.equal(crowded.tracks[3].id, crowded.overlays!.at(-1)!.track)
  const text = makeCompound(p, ['t']).project
  assert.equal(text.tracks.findIndex(({ id }) => id === text.overlays!.at(-1)!.track), 3)
})

test('a frame resolves compounds, their speed, their end and their keys', () => {
  const p = example()
  const composition = new Composition(p)
  const [first, second] = [3, 8.5].map((time) => composition.frame(time).current!)
  assert.deepEqual([first.inner!.current!.clip.id, first.inner!.current!.time, first.inner!.current!.key], ['video', 1, 'a1/v'])
  // 4 + 0.5 * 2 = 5 s inside A is 1 s inside B, played at double speed.
  const deep = second.inner!.current!.inner!.current!
  assert.deepEqual([deep.clip.id, deep.key, deep.speed], ['hidden', 'a2/b/h', 2])
  assert.deepEqual(mediaLayers(composition.frame(3)).map(({ key }) => key), ['a1/v', 'a3/v'])
  // Nothing past the end, except on the outgoing side of a transition.
  const long = { ...p, segments: [shot('a', 'A', 0, 8), shot('p', 'photo', 8, 10, { transition: 'dissolve' as const, transitionDuration: 1 })], overlays: [] }
  assert.equal(new Composition(long).frame(7).current!.inner, undefined)
  const whole = { ...long, segments: [shot('a', 'A', 0, 6), { ...long.segments[1], start: 6, end: 8 }] }
  const out = new Composition(whole).frame(6.5).previous!
  assert.deepEqual(mediaLayers({ ...out.inner!, overlays: [] }).map(({ key, time }) => [key, time]), [['a/b/h', 2.5]])
  // Trimmed, it goes on with what comes next inside.
  const trimmed = { ...whole, segments: [shot('a', 'A', 0, 3), { ...long.segments[1], start: 3, end: 5 }] }
  assert.deepEqual(new Composition(trimmed).frame(3.5).previous!.inner!.current!.time, 3.5)
  // Without a main shot at the end the last picture stays.
  const held = { ...whole, otherSequences: [sequence('A', { segments: [shot('v', 'video', 0, 4)], overlays: [shot('x', 'photo', 3, 6, { track: 'o' })], tracks: [track('main', 'main'), track('o', 'overlay')] })] }
  assert.deepEqual(new Composition(held).frame(6.5).previous!.inner!.overlays.map(({ key }) => key), ['a/x'])
})

test('a shot with an angle shows only the track of that camera, and cuts between angles share their readers', () => {
  const tracks = [track('main', 'main'), track('x', 'overlay'), track('y', 'overlay')]
  const p = example({
    clips: [media('video', 'video', 9), media('photo', 'image', 5), compound('A', 6)], overlays: [], texts: [],
    segments: [shot('1', 'A', 0, 2, { angle: 'x' }), shot('2', 'A', 2, 3, { angle: 'y', offset: 2 }), shot('3', 'A', 3, 6, { angle: 'x', offset: 3 })],
    otherSequences: [sequence('A', { tracks, overlays: [shot('vx', 'video', 0, 4, { track: 'x' }), shot('py', 'photo', 0, 6, { track: 'y' })], texts: [] }, { multicam: { sound: 'x' } })],
  })
  const composition = new Composition(p), keys = (time: number) => mediaLayers(composition.frame(time)).map(({ key }) => key)
  assert.deepEqual([keys(1)[0].endsWith('/vx'), keys(2.5)[0].endsWith('/py'), keys(5)], [true, true, []])
  assert.equal(keys(1)[0], keys(3.5)[0])
})

/** An item without its id, group and track, which change on the way. */
const bare = (list: { id: string; group?: string; track?: string }[] | undefined) => list?.map(({ id: _, group: __, track: ___, ...item }) => JSON.parse(JSON.stringify(item)))
test('breaking apart brings everything back to its place', () => {
  const p = timed({
    ...blank(), transition: 'dissolve', clips: [media('photo', 'image', 5), media('video', 'video', 9)],
    tracks: [track('main', 'main'), track('o1', 'overlay'), track('o2', 'overlay', { hidden: true }), track('t1', 'title'), track('a1', 'audio', { muted: true })],
    segments: [shot('a', 'photo', 0, 2), shot('b', 'video', 2, 4, { transition: 'dip', transitionDuration: 0.5 }), shot('c', 'photo', 4, 5), shot('d', 'photo', 5, 8)],
    overlays: [shot('late', 'photo', 6, 7, { track: 'o1' }), shot('o', 'photo', 2.5, 3, { track: 'o1', group: 'g' }), shot('h', 'video', 3, 5, { track: 'o2', group: 'g' })],
    texts: [{ id: 't', kind: 'title', text: 't', start: 2, end: 5, track: 't1' }],
  })
  const compound = makeCompound(p, ['b', 'c', 'o', 'h', 't']), made = { ...compound, project: settle(p, compound.project) }
  const { project, ids, notes } = breakApart(made.project, made.id)
  assert.deepEqual([bare(project.segments), bare(project.overlays), bare(project.texts), notes], [bare(p.segments), bare(p.overlays), bare(p.texts), []])
  assert.deepEqual([project.magnet, ids.length, project.duration], [true, 5, 8])
  assert.deepEqual(project.tracks.map(({ kind, hidden }) => [kind, !!hidden]), [['main', false], ['overlay', false], ['overlay', true], ['title', false], ['overlay', false]])
  assert.equal(new Set(project.overlays!.map(({ group }) => group)).size, 2)
  const all = new Set(project.tracks.map(({ id }) => id))
  assert.ok([...project.overlays!, ...project.texts!].every(({ track }) => all.has(track!)))
})

test('breaking apart cuts to the part that was shown, and says what it changes', () => {
  const song = { name: 'song', file: new File([], 'song'), buffer: { duration: 5 } as AudioBuffer, analysis: emptyAnalysis }
  const inner = sequence('A', {
    tracks: [track('main', 'main'), track('o', 'overlay'), track('s', 'audio')], magnet: false, song, musicMix: { volume: 0.5, fadeIn: 1 },
    segments: [shot('v', 'video', 0, 2, { mix: { fadeIn: 1, fadeOut: 1 } }), shot('b', 'B', 4, 6, { transition: 'dip' })],
    overlays: [shot('gone', 'photo', 0, 1, { track: 'o' })],
    audio: [{ id: 'a', name: 'a', file: new File([], 'a'), start: 1.5, end: 6, offset: 1, track: 's' }],
  })
  const p = example({ otherSequences: [inner, sequence('B', { segments: [shot('h', 'hidden', 0, 2)] })], segments: [shot('p1', 'photo', 0, 2), shot('a', 'A', 2, 6, { offset: 1, transition: 'wipe-left' }), shot('p2', 'photo', 6, 7)], overlays: [shot('o', 'A', 0, 6, { track: 'o1', visual: { scale: 0.5 } })], texts: [] })
  const main = breakApart(p, 'a').project
  const [, v, b] = main.segments
  assert.deepEqual([v.start, v.end, v.offset, v.mix, v.transition], [2, 3, 1, { fadeIn: 0, fadeOut: 1 }, 'wipe-left'])
  assert.deepEqual([b.start, b.end, b.offset, b.transition], [5, 6, 0, 'dip'])
  assert.deepEqual([main.magnet, breakApart(p, 'a').notes], [false, ['The main track magnet was turned off, because the clip has gaps.']])
  assert.deepEqual([main.overlays!.length, main.audio!.map(({ start, end, offset }) => [start, end, offset])], [1, [[2.5, 6, 1], [2, 6, 1]]])
  assert.deepEqual([main.audio![1].mix, main.audio![1].sourceDuration, main.song], [{ volume: 0.5, fadeIn: 0 }, 5, null])
  // The other shot keeps its compound, so the one inside is copied.
  assert.notEqual(b.clipId, 'B')
  const alone = breakApart({ ...p, overlays: [] }, 'a').project
  assert.equal(alone.segments[2].clipId, 'B')

  const over = breakApart(p, 'o')
  assert.deepEqual([over.notes, over.project.magnet], [["The compound clip's own look and sound settings were removed."], true])
  const lowest = over.project.tracks[2]
  assert.deepEqual(over.project.tracks.map(({ kind }) => kind), ['main', 'overlay', 'overlay', 'overlay', 'audio', 'audio', 'title'])
  assert.deepEqual(over.project.overlays!.map(({ track }) => track === lowest.id), [true, true, false])
  assert.equal(over.project.overlays![1].transition, undefined)
  assert.throws(() => breakApart(example(), 'a2'), /^Error: Set the speed of this compound clip to 1x first\.$/)
})

test('breaking a multicamera clip apart brings the shown camera and the one with the sound', () => {
  const tracks = [track('main', 'main'), track('x', 'overlay'), track('y', 'overlay'), track('z', 'overlay')]
  const overlays = ['x', 'y', 'z'].map((id, i) => shot('v' + id, 'video', i, 4, { track: id }))
  const p = example({
    clips: [media('video', 'video', 9), media('photo', 'image', 5), compound('A', 4)], overlays: [], texts: [], magnet: false,
    segments: [shot('1', 'A', 0, 2, { angle: 'x' }), shot('2', 'A', 2, 4, { angle: 'y', offset: 2 }), shot('early', 'A', 4, 4.8, { angle: 'x' })],
    otherSequences: [sequence('A', { tracks, overlays }, { multicam: { sound: 'y' } })],
  })
  const parts = (id: string) => {
    const { project } = breakApart(p, id), order = project.tracks.map(({ id }) => id)
    return project.overlays!.toSorted((a, b) => order.indexOf(a.track!) - order.indexOf(b.track!)).map(({ start, end, offset, mix }) => [start, end, offset, !!mix?.mute])
  }
  assert.deepEqual(parts('1'), [[1, 2, 0, false], [0, 2, 0, true]])
  assert.deepEqual(parts('2'), [[2, 4, 1, false]])
  assert.deepEqual(parts('early'), [[4, 4.8, 0, true]])
})

test('opening and leaving a compound keep the place under the playhead', () => {
  const p = example()
  const a = openCompound(p, p.segments[2], 8.25)
  assert.deepEqual([currentSequence(a).id, currentSequence(a).playhead, currentSequence(a).path], ['s-A', 4.5, [{ sequence: 'main', shot: 'a2' }]])
  const b = openCompound(a, a.segments[1], 1)
  assert.deepEqual([currentSequence(b).playhead, currentSequence(b).path?.length], [0, 2])
  const back = leaveCompound(b, 1.5)
  assert.deepEqual([currentSequence(back.project).playhead, back.shot?.id, currentSequence(back.project).path], [5.5, 'b', currentSequence(a).path])
  const out = leaveCompound(back.project, 5.5)
  assert.deepEqual([currentSequence(out.project).playhead, out.shot?.id, currentSequence(out.project).path, out.project.segments], [8.75, 'a2', undefined, p.segments])
  // Outside of the shot the playhead stays where it was.
  assert.equal(currentSequence(leaveCompound(a, 1).project).playhead, 8.25)
  assert.equal(thumbOf({ ...p, clips: p.clips.map((clip) => (clip.kind === 'compound' ? clip : { ...clip, thumb: clip.id })) }, { clipId: 'A' }), 'video')
})

test('several cameras become one multicamera clip in the place of the first', () => {
  const p = timed({
    ...blank(), clips: [media('one', 'video', 30), media('two', 'video', 30), media('photo', 'image', 5)],
    tracks: [track('main', 'main'), track('o1', 'overlay'), track('o2', 'overlay'), track('t1', 'title')],
    segments: [shot('p1', 'photo', 0, 2), shot('a', 'one', 2, 12, { offset: 3, transition: 'dip', visual: { x: 0.2, scale: 2, fit: 'fill', cropLeft: 0.1, saturation: 0.5 }, visualKeyframes: [{ time: 0, x: 0.1 }, { time: 1, x: 0.3, opacity: 0.5 }] }), shot('b', 'two', 12, 15), shot('p2', 'photo', 15, 17)],
    overlays: [shot('c', 'two', 2, 10, { track: 'o2', mix: { mute: true, volume: 0.5 } }), shot('d', 'one', 2, 6, { track: 'o1', group: 'g' })],
  })
  const angles = anglesOf(p, [...p.overlays!, p.segments[2], p.segments[1]])
  assert.deepEqual(angles.map(({ id }) => id), ['a', 'd', 'c', 'b'])
  const { project, id } = makeMulticam(p, angles, 'c', new Map([['c', 1.5], ['d', -4]]))
  const inner = project.otherSequences![0], made = project.segments[1]
  // The file of a begins at -1 s, so that of c at 0.5 s and that of d at -5 s, which is the start.
  assert.deepEqual(inner.timeline.overlays!.map(({ start, end, offset }) => [start, end, offset]), [[7, 17, 3], [0, 4, 0], [5.5, 13.5, 0], [17, 20, 0]])
  assert.deepEqual([inner.name, inner.compound, inner.multicam!.sound, inner.timeline.segments], ['Multicam 1', true, inner.timeline.tracks[3].id, []])
  assert.deepEqual([inner.timeline.overlays![0].visual, inner.timeline.overlays![0].visualKeyframes, inner.timeline.overlays![2].mix], [{ fit: 'fill', cropLeft: 0.1, saturation: 0.5 }, [{ time: 1, opacity: 0.5 }], { mute: false, volume: 0.5 }])
  assert.deepEqual([id, made.angle, made.transition, project.overlays], ['a', inner.timeline.tracks[1].id, 'dip', []])
  assert.deepEqual(spans(project.segments), [['p1', 0, 2], ['a', 2, 22], ['p2', 22, 24]])
  // Without the magnet a clip that has no room goes above the main track.
  const free = makeMulticam({ ...p, magnet: false }, angles, 'a', new Map([['d', -4]])).project
  assert.deepEqual([spans(free.segments), spans(free.overlays), free.overlays![0].track], [[['p1', 0, 2], ['p2', 15, 17]], [['a', 2, 22]], 'o1'])
  // On overlay tracks it starts where the earliest one was.
  const above = settle(p, makeMulticam(p, anglesOf(p, p.overlays!), 'd', new Map()).project)
  assert.deepEqual([above.overlays!.map(({ start, end, track }) => [start, end, track]), above.segments], [[[2, 10, 'o1']], p.segments])
})

test('what cannot become a multicamera clip says why', () => {
  const p = example({ overlays: [shot('o', 'video', 0, 1, { track: 'o1' }), shot('fast', 'video', 2, 3, { track: 'o1', speed: 2 })], segments: [shot('v', 'video', 0, 2), shot('locked', 'video', 2, 3, { locked: true }), shot('a', 'A', 3, 5)] })
  const [v, locked, a] = p.segments, [o, fast] = p.overlays!
  assert.throws(() => anglesOf(p, [v, o, a]), /^Error: Select only videos for a multicamera clip\.$/)
  assert.throws(() => anglesOf(p, [v, o, ...p.texts!]), /Select only videos/)
  assert.throws(() => anglesOf(p, [v, fast]), /Set the speed of these items to 1x before syncing/)
  assert.throws(() => anglesOf(p, [v, locked]), /Unlock this item first/)
  const many = Array.from({ length: 10 }, (_, i) => shot('m' + i, 'video', i, i + 1))
  assert.throws(() => anglesOf({ ...p, segments: many }, many), /^Error: A multicamera clip can have up to 9 angles\.$/)
})
