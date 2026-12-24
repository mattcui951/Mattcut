import assert from 'node:assert/strict'
import type { Clip, InnerTimeline, Scene, Segment, Track } from '../src/model'
import { Composition, type Frame, type Layer } from '../src/render-composition'
import { partsOf, Signer, type Part } from '../src/signatures'
import { visibleTitles, type TextCue } from '../src/titles'

/** The same numbers in every run. */
export function generator(seed: number) {
  const next = () => {
    seed = (seed + 0x6d2b79f5) | 0
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed)
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
  return {
    next, between: (a: number, b: number) => a + (b - a) * next(), chance: (share: number) => next() < share,
    pick: <T>(list: readonly T[]) => list[Math.floor(next() * list.length)],
  }
}
type Random = ReturnType<typeof generator>
export const size = { width: 1280, height: 720 }
export const keyOf = (clip: Clip) => clip.url
const transitions = ['cut', 'dissolve', 'flash', 'dip', 'wipe-left', 'wipe-right'] as const
let ids = 0
export const id = () => 'i' + ids++

const visual = (r: Random) => ({ x: r.between(-0.5, 0.5), scale: r.between(0.2, 2), opacity: r.next(), cropLeft: r.between(0, 0.4), brightness: r.between(0.5, 1.5), mirrorX: r.chance(0.5) })
const keyframes = (r: Random) => Array.from({ length: 3 }, () => ({ time: r.between(0, 4), x: r.between(-1, 1), rotation: r.between(0, 90) })).sort((a, b) => a.time - b.time)
export const shot = (r: Random, clips: string[], start: number, end: number, more: Partial<Segment> = {}): Segment => ({
  id: id(), clipId: r.pick(clips), start, end, offset: r.between(0, 3), locked: false, ...(r.chance(0.3) && { visual: visual(r) }), ...(r.chance(0.2) && { visualKeyframes: keyframes(r) }),
  ...(r.chance(0.4) && { transition: r.pick(transitions) }), ...(r.chance(0.3) && { transitionDuration: r.between(0, 1.5) }), ...(r.chance(0.2) && { speed: r.pick([0.5, 1.5, 2]) }), ...more,
})
type Timeline = InnerTimeline['timeline']
function timeline(r: Random, clips: string[], length: number): Timeline {
  const segments: Segment[] = []
  for (let at = 0; at < length;) {
    const end = Math.min(length, at + r.between(0.4, 4))
    // Some gaps.
    if (!r.chance(0.12)) segments.push(shot(r, clips, at, end))
    at = end
  }
  const tracks: Track[] = [{ id: 'main', kind: 'main' }, { id: 'a', kind: 'overlay' }, { id: 'b', kind: 'overlay' }, { id: 't', kind: 'title' }]
  const overlays = Array.from({ length: 4 }, () => {
    const start = r.between(0, length - 1)
    return shot(r, clips, start, Math.min(length, start + r.between(0.3, 5)), { track: r.pick(['a', 'b']) })
  })
  const texts = Array.from({ length: 4 }, (): TextCue => {
    const start = r.between(0, length - 0.5)
    return { id: id(), kind: r.pick(['title', 'caption']), text: 'text ' + r.next(), start, end: start + r.between(0.2, 4), track: 't' }
  })
  return { segments, overlays, texts, tracks, beats: [], transition: r.pick(transitions), zoom: false, duration: length, ratio: '16:9' }
}
export const media = ['v1', 'v2', 'v3']
export function project(r: Random): Scene {
  const clip = (name: string, more: Partial<Clip> = {}): Clip => ({ id: name, name, kind: 'video', duration: 3 + Number(name[1]), url: name, thumb: '', width: 640, height: 360, ...more })
  const compound = (name: string, sequence: string) => clip(name, { kind: 'compound', sequence, duration: 6, url: '' })
  return {
    ...timeline(r, [...media, 'c1', 'c2'], 14), fps: 24, zoom: r.chance(0.3), beats: Array.from({ length: 12 }, () => ({ time: r.between(0, 14), strength: r.next() })),
    clips: [...media.map((name) => clip(name)), compound('c1', 's1'), compound('c2', 's2')],
    // The second one has the first one inside.
    otherSequences: [{ id: 's1', timeline: timeline(r, media, 6) }, { id: 's2', timeline: timeline(r, [...media, 'c1'], 6) }],
  }
}

const replace = <T>(list: T[], i: number, value: T) => list.map((one, at) => (at === i ? value : one))
function changeTimeline<T extends Timeline>(r: Random, scene: T, clips: string[]): T {
  const list = r.pick(['segments', 'segments', 'overlays'] as const), shots = scene[list]!, texts = scene.texts!
  const i = Math.floor(r.next() * shots.length), one = shots[i], t = Math.floor(r.next() * texts.length)
  const patch = (more: Partial<Segment>) => (one ? { ...scene, [list]: replace(shots, i, { ...one, ...more }) } : scene)
  const write = (more: Partial<TextCue>) => ({ ...scene, texts: replace(texts, t, { ...texts[t], ...more }) })
  return r.pick<() => T>([
    () => patch({ offset: r.between(0, 4) }), () => patch({ clipId: r.pick(clips) }), () => patch({ visual: visual(r) }), () => patch({ visualKeyframes: keyframes(r) }),
    () => patch({ transition: r.pick(transitions) }), () => patch({ transitionDuration: r.between(0, 2) }), () => patch({ speed: r.pick([0.5, 1, 2, 3]) }),
    () => patch({ disabled: !one?.disabled }), () => patch({ angle: r.pick([undefined, 'a', 'b', 'main']) }),
    () => patch({ end: one && one.end - (one.end - one.start) * r.between(0, 0.4) }), () => patch({ start: one && one.start + (one.end - one.start) * r.between(0, 0.4) }),
    () => {
      // The cut between two shots moves.
      const left = scene.segments[i], next = scene.segments[i + 1]
      if (!left || !next || left.end !== next.start) return scene
      const cut = r.between(left.start + 0.05, next.end - 0.05)
      return { ...scene, segments: replace(replace(scene.segments, i, { ...left, end: cut }), i + 1, { ...next, start: cut }) }
    },
    () => ({ ...scene, [list]: shots.filter((_, at) => at !== i) }),
    () => ({ ...scene, overlays: [...scene.overlays!, shot(r, clips, r.between(0, 4), r.between(4, scene.duration), { track: r.pick(['a', 'b']) })].slice(-6) }),
    () => write({ text: 'new ' + r.next() }), () => write({ start: r.between(0, texts[t].end) }), () => write({ size: r.between(2, 12) }),
    () => ({ ...scene, transition: r.pick(transitions) }), () => ({ ...scene, ratio: r.pick(['16:9', '9:16', '1:1'] as const) }),
    () => ({ ...scene, tracks: [scene.tracks![0], ...scene.tracks!.slice(1).sort(() => r.next() - 0.5)] }),
    () => ({ ...scene, tracks: scene.tracks!.map((track) => (r.chance(0.3) ? { ...track, hidden: !track.hidden } : track)) }),
  ])()
}
function edit(r: Random, scene: Scene): Scene {
  const where = r.next(), inner = scene.otherSequences!
  if (where < 0.55) return changeTimeline(r, scene, [...media, 'c1', 'c2'])
  if (where < 0.75) {
    const i = r.pick([0, 1])
    return { ...scene, otherSequences: replace(inner, i, { ...inner[i], timeline: changeTimeline(r, inner[i].timeline, i ? [...media, 'c1'] : media) }) }
  }
  return r.pick<() => Scene>([
    () => ({ ...scene, zoom: !scene.zoom }), () => ({ ...scene, background: r.pick(['#111111', '#224466', undefined]) }), () => ({ ...scene, duration: r.between(11, 15) }),
    () => ({ ...scene, canvasFill: r.pick([undefined, { mode: 'blur' as const, strength: r.next() }, { mode: 'pattern' as const, pattern: 'dots' as const }]) }),
    () => ({ ...scene, beats: [...scene.beats, { time: r.between(0, 14), strength: r.next() }].slice(-14) }), () => ({ ...scene, beats: scene.beats.filter(() => !r.chance(0.15)) }),
    () => ({ ...scene, clips: replace(scene.clips, 1, { ...scene.clips[1], url: 'v' + Math.floor(r.next() * 9), duration: r.between(2, 8) }) }),
    () => ({ ...scene, otherSequences: inner.map((one) => (r.chance(0.5) ? { ...one, timeline: { ...one.timeline, duration: r.between(4, 7) } } : one)) }),
  ])()
}

/** What a frame shows, without the names of things and without the shot that only gets loaded ahead. */
const layerText = (layer: Layer | undefined): unknown =>
  layer && [layer.clip.kind === 'compound' ? '' : keyOf(layer.clip), layer.clip.duration, layer.time, layer.speed, layer.visual, layer.inner && frameText(layer.inner)]
const frameText = (frame: Frame): unknown => [
  layerText(frame.current), layerText(frame.previous), frame.overlays.map(layerText), frame.transition, frame.mix, frame.zoom, frame.flash, frame.background, frame.canvasFill, frame.time, frame.ratio,
  visibleTitles(frame.texts, frame.time).map(({ id, group, locked, disabled, track, ...cue }) => cue),
]
/** The pictures of a part. Worked out only where they are compared. */
function pictures(scene: Scene, { frames: [first, end] }: Part) {
  let list: string[] | undefined
  return () => {
    if (list) return list
    const composition = new Composition(scene)
    return (list = Array.from({ length: end - first }, (_, i) => JSON.stringify(frameText(composition.frame((first + i) / 24)))))
  }
}

/** 5,000 edits. The four files with this test make 20,000 and run next to each other. */
export async function randomEdits(seed: number) {
  const r = generator(seed)
  let scene = project(r), kept = 0, changed = 0, seen = new Map<number, { signature?: string; frames: () => string[] }>()
  for (let n = 0; n < 5_000; n++) {
    if (n % 25 === 0) {
      scene = project(r)
      seen = new Map()
    }
    scene = edit(r, scene)
    const signer = new Signer(scene, keyOf, size), now: typeof seen = new Map()
    for (const part of partsOf(scene)) {
      const signature = await signer.signature(part), before = seen.get(part.index), frames = pictures(scene, part)
      assert.ok(signature)
      if (before && before.signature !== signature) changed++
      else if (before) {
        assert.deepEqual(frames(), before.frames(), `edit ${n}, part ${part.index}`)
        kept++
      }
      now.set(part.index, { signature, frames })
    }
    seen = now
  }
  // Both happen often, so the test tells something.
  assert.ok(kept > 2_500 && changed > 2_500, `${kept} kept, ${changed} changed`)
}
