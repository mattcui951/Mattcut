import type { AudioItem } from '../src/audio'
import type { Segment, Track } from '../src/model'
import { blank, recut, type Media, type Project } from '../src/project'
import type { TextCue } from '../src/titles'

export const frameTime = (frame: number) => frame / 30
export const clip = (id: string, kind: Media['kind'], duration: number, more: Partial<Media> = {}): Media =>
  ({ id, kind, duration, name: id + (kind === 'image' ? '.png' : '.mp4'), url: '/demo/' + id, thumb: 'data:thumb', width: 1280, height: 720, ...more })
export const shot = (id: string, start: number, end: number, more: Partial<Segment> = {}): Segment =>
  ({ id, clipId: 'video', start, end, offset: 0, locked: false, ...more })
export const title = (id: string, start: number, end: number, track: string, more: Partial<TextCue> = {}): TextCue =>
  ({ id, kind: 'title', start, end, text: id, track, ...more })
export const sound = (id: string, start: number, end: number, track: string, more: Partial<AudioItem> = {}): AudioItem =>
  ({ id, name: id + '.wav', file: new File([id], id + '.wav'), start, end, offset: 0, track, ...more })
export const track = (id: string, kind: Track['kind']): Track => ({ id, kind })

/** Three shots, three overlays on two tracks, two titles and two sounds in 9 seconds. */
export function example(magnet = true): Project {
  return {
    ...blank(), id: 'project-1', name: 'Example', duration: 9, magnet, clips: [clip('video', 'video', 4), clip('photo', 'image', 5)],
    tracks: [track('main', 'main'), track('o1', 'overlay'), track('o2', 'overlay'), track('t1', 'title'), track('t2', 'title'), track('a1', 'audio'), track('a2', 'audio')],
    segments: [shot('m1', 0, 2), shot('m2', 2, 5), shot('m3', 5, 9)],
    overlays: [shot('x', 0, 2, { track: 'o1' }), shot('y', 4, 6, { track: 'o1' }), shot('z', 1, 5, { track: 'o2' })],
    texts: [title('low', 0, 2, 't1'), title('high', 5, 8, 't2')],
    audio: [sound('s1', 1, 4, 'a1'), sound('s2', 4, 9, 'a2')],
  }
}

/** The sample project as MattCut makes it, with made-up beats in place of its music. */
export function sample(): Project {
  const beats = Array.from({ length: 32 }, (_, i) => ({ time: i / 2, strength: 1, manual: false }))
  const song = { name: 'First Light.wav', buffer: { duration: 16 } as AudioBuffer, analysis: { beats, peaks: [], bpm: 120, accents: [], sections: [] } }
  const clips = ['Alpenglow', 'Snake River', 'Moulton Barn', 'Oxbow Bend'].map((name, i) =>
    clip(`sample-${i + 1}`, 'video', 8, { name: name + '.mp4', url: `/mattcut/demo/${i + 1}.mp4`, thumb: `/mattcut/demo/${i + 1}.jpg` }))
  return recut({ ...blank(), name: 'Teton Sunrise', song, clips, beats })
}
