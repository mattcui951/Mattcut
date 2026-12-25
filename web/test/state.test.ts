import assert from 'node:assert/strict'
import { test } from 'node:test'
import { stateOf, stateText } from '../src/commands/state'
import { makeCompound } from '../src/compounds'
import type { Project } from '../src/project'
import { example, shot, sound, title } from './session-example'
import { sameAsSaved } from './saved-text'

/** Compound clips and their timelines get new ids, which are always the same here. */
function named(p: Project, ids: Record<string, string>): Project {
  if (Array.isArray(p)) return p.map((one) => named(one, ids)) as never
  if (typeof p === 'string') return (ids[p] ?? p) as never
  if (!p || typeof p !== 'object' || p instanceof Blob) return p
  return Object.fromEntries(Object.entries(p).map(([key, value]) => [key, named(value, ids)])) as never
}
/** A project with an item of every kind, and most of what can be set on them. */
function everything(): Project {
  const p = example()
  const full: Project = {
    ...p, id: '0a1b2c3d-project', name: 'Summer trip', ratio: '9:16', fps: 25, stillSeconds: 3, transition: 'cut',
    clips: p.clips.map((one, i) => ({ ...one, url: 'blob:' + i, waveform: [1, 2, 3], ...(i && { offline: true }) })) as Project['clips'],
    tracks: p.tracks.map((one) => (one.id === 'o2' ? { ...one, locked: true } : one.id === 'a2' ? { ...one, muted: true } : one)) as Project['tracks'],
    segments: [
      { ...p.segments[0], offset: 1, speed: 0.5, mix: { volume: 0.4, fadeIn: 0.25, fadeOut: 0 } }, p.segments[1],
      shot('m3', 5, 9, { clipId: 'photo', locked: true, transition: 'dissolve', transitionDuration: 0.4, visual: { x: 0.123456, y: 0.5, scale: 1, fit: 'fill' } as never }),
    ],
    overlays: [shot('x', 0, 2, { track: 'o1', group: '11112222-group' }), shot('y', 4, 6.0004, { track: 'o1', disabled: true, visualKeyframes: [{ time: 0.33333, x: 0.5, y: 0.5, scale: 1 }] as never }), p.overlays![2]],
    texts: [title('low', 0, 2, 't1', { text: 'Two\nlines', size: 90, color: '#ff0000', group: '11112222-group' }), title('high', 5, 8, 't2', { kind: 'caption', speaker: 'Ana' })],
    audio: [sound('s1', 1, 4, 'a1', { sourceDuration: 9, offset: 2, mix: { volume: 0.5, fadeIn: 0, fadeOut: 1 } }), sound('s2', 4, 9, 'a2', { sourceDuration: 5 })],
    song: { name: 'song.mp3', file: new File(['x'], 'song.mp3'), buffer: { duration: 63.12345 } as AudioBuffer, analysis: { bpm: 120.00049, beats: [] } as never }, beats: [1, 2, 3],
    markers: [1.23456, 4], markerDetails: [{ time: 4, name: 'Chorus', color: '#ff8800' }],
  }
  const { project, id } = makeCompound(full, ['m2']), made = project.clips.at(-1)!
  return named(project, { [id]: 'cccc1111-item', [made.id]: 'cccc2222-clip', [(made as { sequence?: string }).sequence!]: 'cccc3333-timeline' })
}

test('the state of a project with every kind of item is the same as the saved text', () => {
  const state = stateOf(everything(), 7), json = JSON.stringify(state, null, 2)
  sameAsSaved('state.json', json + '\n')
  sameAsSaved('state.txt', stateText(state) + '\n')
  for (const hidden of ['blob:', 'thumb', 'waveform', 'data:', '"file"', '"buffer"']) assert.ok(!json.includes(hidden), hidden)
})

test('the text of a long project stays under 200 lines and says what it leaves out', () => {
  const p = example()
  for (const [items, sources, marks] of [[400, 1, 0], [300, 90, 60], [10, 300, 0], [3, 1, 400], [150, 30, 10]]) {
    const long = {
      ...p, clips: Array.from({ length: sources }, (_, i) => ({ ...p.clips[0], id: i ? 'clip' + i : 'video' })), overlays: [], audio: [],
      segments: Array.from({ length: items }, (_, i) => shot('m' + i, i, i + 1)), markers: Array.from({ length: marks }, (_, i) => i),
    }
    const state = stateOf(long, 0), text = stateText(state), lines = text.split('\n')
    assert.ok(lines.length < 200, `${lines.length} lines`)
    const total = items + 2, shown = lines.filter((line) => /^ {2}\S+ {2}[\d.]+ - /.test(line)).length
    const left = Number(/(\d+) more items left out\. Use --json/.exec(text)?.[1] ?? 0)
    assert.equal(shown + left, total)
    assert.equal(state.tracks.flatMap((track) => track.items).length, total)
  }
})

test('an empty project has a state', () => {
  const p = { ...example(), clips: [], segments: [], overlays: undefined, texts: undefined, audio: undefined, duration: 0 }
  assert.match(stateText(stateOf(p, 0)), /Media: none/)
})
