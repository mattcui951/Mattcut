import assert from 'node:assert/strict'
import test from 'node:test'
import type { Scene, Segment } from '../src/model'
import { partsOf, Signer } from '../src/signatures'
import { generator, id, keyOf, media, project, shot, size } from './signature-edits'

const signatures = async (scene: Scene) => {
  const signer = new Signer(scene, keyOf, size)
  return Promise.all(partsOf(scene).map((part) => signer.signature(part)))
}
test('sound, names, markers, locks and groups keep the signatures', async () => {
  const r = generator(7), scene = { ...project(r), zoom: false }, before = await signatures(scene)
  const shots = (list: Segment[] = []) => list.map((one) => ({ ...one, id: id(), locked: true, group: 'g', mix: { volume: 0.2 } }))
  const next = {
    ...scene, name: 'New name', markers: [1, 2], markerDetails: [], musicMix: { volume: 0.5 }, audio: [{}], guides: [{}], song: {}, id: 'other',
    segments: shots(scene.segments), overlays: shots(scene.overlays), texts: scene.texts!.map((cue) => ({ ...cue, id: id(), group: 'g', locked: true })),
    clips: scene.clips.map((clip) => ({ ...clip, name: 'renamed', thumb: 'data:' })), tracks: scene.tracks!.map((track) => ({ ...track, locked: true, muted: true })),
    otherSequences: scene.otherSequences!.map((one) => ({ ...one, name: 'renamed', playhead: 3, timeline: { ...one.timeline, segments: shots(one.timeline.segments) } })),
  } as Scene
  assert.deepEqual(await signatures(next), before)
})
test('an edit changes only the parts it touches, and taking it back gives the old signatures', async () => {
  const r = generator(3), clean = { transition: undefined, visual: undefined }
  const scene: Scene = { ...project(r), segments: [0, 2, 4, 6, 8, 10, 12].map((at) => shot(r, media, at, at + 2, clean)), overlays: [], texts: [], transition: 'cut' }
  const before = await signatures(scene)
  const after = await signatures({ ...scene, segments: scene.segments.map((one) => (one.start === 6 ? { ...one, offset: 9 } : one)) })
  assert.deepEqual(after.map((one, i) => one === before[i]), [true, false, true])
  assert.deepEqual(await signatures({ ...scene, segments: scene.segments.map((one) => ({ ...one })) }), before)
})
test('parts lie on a grid of five seconds, and the last one ends with the timeline', () => {
  assert.deepEqual(partsOf({ duration: 12.5, fps: 24 }).map(({ start, end, frames }) => [start, end, ...frames]), [[0, 5, 0, 120], [5, 10, 120, 240], [10, 12.5, 240, 300]])
  // A rounding error does not add a part.
  assert.equal(partsOf({ duration: 10.000000000000002, fps: 30 }).length, 2)
  assert.equal(partsOf({ duration: 0 }).length, 0)
})
test('a signature waits until every file in the part is known', async () => {
  const r = generator(5), scene: Scene = { ...project(r), overlays: [], segments: [shot(r, ['v1'], 0, 5), shot(r, ['v2'], 5, 10)], duration: 10, transition: 'cut' }
  const signer = new Signer(scene, (clip) => (clip.id === 'v2' ? undefined : clip.url), size)
  const [first, second] = partsOf(scene)
  assert.ok(await signer.signature(first))
  assert.equal(await signer.signature(second), undefined)
})
