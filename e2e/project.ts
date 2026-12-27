import { readFileSync, writeFileSync } from 'node:fs'
import type { TestInfo } from '@playwright/test'
import { expect, fixture, type Draft, type Studio } from './studio'

const types: Record<string, string> = { mp4: 'video/mp4', png: 'image/png', wav: 'audio/wav', webm: 'video/webm', mov: 'video/quicktime', svg: 'image/svg+xml' }

/** A .mattcut file from a manifest and fixtures. The manifest refers to a file by its position. */
export function pack(manifest: Draft, names: string[]) {
  const files = names.map((name) => ({ name, data: readFileSync(fixture(name)) }))
  const text = Buffer.from(JSON.stringify({
    ...manifest, files: files.map(({ name, data }) => ({ name, size: data.length, type: types[name.split('.').at(-1)!] })),
  }))
  const size = Buffer.alloc(4)
  size.writeUInt32BE(text.length)
  return Buffer.concat([Buffer.from('MattCut1'), size, text, ...files.map(({ data }) => data)])
}

const sources = ['clip.mp4', 'quad.png', 'brown.png', 'tone.wav']
/** Clip ids are the names without their extension. */
export const shot = (id: string, clipId: string, start: number, end: number, more: Draft = {}) =>
  ({ id, clipId, start, end, offset: 0, locked: false, ...more })
export const cue = (id: string, kind: 'title' | 'caption', start: number, end: number, more: Draft = {}) =>
  ({ id, kind, start, end, text: id, ...more })
export const tone = (id: string, start: number, end: number, more: Draft = {}) =>
  ({ id, name: 'tone.wav', index: 3, start, end, offset: 0, sourceDuration: 2, ...more })
export const small = (x: number, y: number, more: Draft = {}) => ({ visual: { fit: 'fit', scale: 0.2, x, y, ...more } })

/** A project in the current format. Each item names its track, and tracks are listed from bottom to top. A compound clip has an id, a duration and its scene. `other` is a file for one more clip with that id. */
export function project({ audio = [], sequences, compounds = [], ...scene }: Draft, video = sources[0], other?: string) {
  const names = [video, ...sources.slice(1), ...(other ? [other] : [])]
  const base = {
    name: 'Layers', ratio: '16:9', transition: 'cut', zoom: false, emphasis: 'all', beats: [], duration: 0, magnet: true,
    follow: { text: false, audio: false, overlay: false }, segments: [], overlays: [], texts: [],
    options: { every: 4, strongOnly: false, minDuration: 0.2, maxDuration: 8, seed: 0 },
  }
  const withMain = (tracks: Draft[] = []) => [{ id: 'main', kind: 'main' }, ...tracks]
  const inner = compounds.map(({ id, audio = [], multicam, scene }: Draft) => ({
    id: 'in ' + id, name: id, playhead: 0, compound: true, ...(multicam && { multicam }), song: null, audio, scene: { ...base, ...scene, name: undefined, tracks: withMain(scene.tracks) },
  }))
  const others = [...(sequences ?? []), ...inner]
  return pack({
    formatVersion: 3, scene: { ...base, ...scene, tracks: withMain(scene.tracks) }, song: null, audio,
    clips: [
      ...['clip', 'quad', 'brown'].map((id, index) => ({ id, index, name: names[index] })),
      ...(other ? [{ id: 'other', index: sources.length, name: other }] : []),
      ...compounds.map(({ id, duration }: Draft) => ({ id, name: id, kind: 'compound', sequence: 'in ' + id, duration, width: 1280, height: 720 })),
    ],
    ...(others.length && { sequences: others, activeSequence: { id: 'main', name: 'Timeline 1', playhead: 0, index: 0 } }),
  }, names)
}
/** Two tracks of every kind, with room to move things around in. */
export const layers = (more: Draft = {}) => project({
  tracks: [
    { id: 'o1', kind: 'overlay' }, { id: 'o2', kind: 'overlay' }, { id: 'c1', kind: 'caption' }, { id: 'c2', kind: 'caption' },
    { id: 't1', kind: 'title' }, { id: 't2', kind: 'title' }, { id: 'a1', kind: 'audio' }, { id: 'a2', kind: 'audio' },
  ],
  segments: [shot('m1', 'clip', 0, 3), shot('m2', 'quad', 3, 6), shot('m3', 'brown', 6, 10)],
  overlays: [
    shot('o-low', 'quad', 0.5, 2.5, { track: 'o1', ...small(-0.3, -0.3) }), shot('o-late', 'brown', 5, 7, { track: 'o1', ...small(-0.3, 0.3) }),
    shot('o-top', 'brown', 1, 4, { track: 'o2', ...small(0.3, -0.3) }),
  ],
  texts: [
    cue('First caption', 'caption', 0, 2, { track: 'c1' }), cue('Second caption', 'caption', 3, 5, { track: 'c1' }),
    cue('Upper caption', 'caption', 1, 3, { track: 'c2' }),
    cue('Low title', 'title', 0, 3, { track: 't1' }), cue('Top title', 'title', 2, 5, { track: 't2', position: 'top' }),
  ],
  audio: [tone('s1', 0.5, 2.5, { track: 'a1' }), tone('s2', 4, 6, { track: 'a1' }), tone('s3', 1, 3, { track: 'a2' })],
  ...more,
})

/** Opens a project file through the Projects dialog. */
export async function openProject(s: Studio, info: TestInfo, data: Buffer, name = 'made.mattcut') {
  const path = info.outputPath(name)
  writeFileSync(path, data)
  // On a phone this is the only way in.
  await s.page.getByTitle('Projects and file options').click()
  await s.page.getByLabel('Open MattCut project').setInputFiles(path)
  await s.idle()
  await expect(s.dialog('Projects')).toHaveCount(0)
  await s.saved()
}

/** A new project whose two pictures become a compound clip. No other timeline was ever open. The playhead is in the middle of the first picture. */
export async function makeCompound(s: Studio) {
  await s.start('quad.png', 'brown.png')
  await expect(s.shots).toHaveCount(2)
  await s.shots.nth(0).click()
  await s.shots.nth(1).click({ modifiers: ['Control'] })
  await s.page.keyboard.press('Alt+g')
  await expect(s.shots).toHaveCount(1)
  await s.saved()
}
/** The same with the playhead at the beginning. */
export async function newCompound(s: Studio) {
  await makeCompound(s)
  await s.page.keyboard.press('Home')
  await s.expectTime(0, 0.001)
  await s.saved()
}
/** The project with that compound clip is open, on its outer timeline and with both pictures inside. */
export async function expectCompound(s: Studio) {
  await expect(s.shots).toHaveCount(1)
  await expect(s.shots).toContainText('Compound 1')
  await expect(s.page.getByRole('button', { name: /^Timelines/ })).toBeVisible()
  await s.expectTime(0, 0.001)
  await s.shots.dblclick()
  await expect(s.page.locator('.sequence-open')).toHaveText('Compound 1')
  await expect(s.shots).toHaveCount(2)
  await s.page.locator('.sequence-back').click()
  await expect(s.shots).toHaveCount(1)
}
