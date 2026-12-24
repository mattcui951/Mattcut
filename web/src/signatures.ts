// Tells rendered parts of a timeline apart by everything that is drawn in them.
import { frameRate, type Clip, type Scene, type Segment } from './model'
import { byTrack, shown, tolerance } from './tracks'
import type { TextCue } from './titles'

/** Parts lie on a fixed grid of this many seconds. */
export const partLength = 5
export type Part = { index: number; start: number; end: number; frames: [first: number, end: number] }
export function partsOf(scene: Pick<Scene, 'duration' | 'fps'>): Part[] {
  const fps = frameRate(scene), step = partLength * fps
  // Rounding must not add a part with nothing in it.
  const count = Math.max(0, Math.ceil(scene.duration * fps - 1e-6))
  return Array.from({ length: Math.ceil(count / step) }, (_, index) => ({
    index, start: index * partLength, end: Math.min((index + 1) * partLength, scene.duration), frames: [index * step, Math.min((index + 1) * step, count)],
  }))
}

// Goes up when the same project is drawn differently, so that older parts no longer count.
const version = 1
const hex = (bytes: ArrayBuffer) => Array.from(new Uint8Array(bytes), (byte) => byte.toString(16).padStart(2, '0')).join('')
const digest = async (text: string) => hex(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text)))

/** Everything about an item except what only the timeline shows, and the sound. An unknown field counts as drawn. */
function drawn(item: Segment | TextCue) {
  const { id, group, locked, disabled, track, ...rest } = item
  if (!('clipId' in rest)) return rest
  const { clipId, mix, ...shot } = rest
  return shot
}
type Timeline = Pick<Scene, 'tracks' | 'overlays' | 'segments' | 'texts' | 'transition' | 'duration' | 'ratio'>
const touches = ({ start, end }: { start: number; end: number }, part: Part) => start < part.end && end > part.start

/** Makes the signatures of a scene. `keyOf` tells the media of a clip apart, or gives nothing while it is not known. */
export class Signer {
  private readonly clips: Map<string, Clip>
  private readonly insides = new Map<string, Promise<string | undefined>>()
  private readonly shots: Segment[]
  private readonly overlays: Segment[]
  private readonly texts: TextCue[]
  private readonly beats: Scene['beats']
  private readonly fill: Promise<string>

  constructor(private readonly scene: Scene, private readonly keyOf: (clip: Clip) => string | undefined, private readonly size: { width: number; height: number }) {
    this.clips = new Map(scene.clips.map((clip) => [clip.id, clip]))
    const { segments, overlays, texts } = this.lists(scene)
    this.shots = segments
    this.overlays = overlays
    this.texts = texts
    this.beats = [...scene.beats].sort((a, b) => a.time - b.time)
    // A picture as the background can be large, so it goes into every part as its digest.
    this.fill = digest(JSON.stringify([scene.canvasFill]))
  }

  /** What is drawn of a timeline, in the order in which it is drawn. */
  private lists(timeline: Timeline) {
    const { segments, overlays, texts } = shown(timeline)
    const real = (shots: Segment[]) => shots.filter(({ clipId, start, end }) => this.clips.has(clipId) && end > start)
    return {
      segments: real(segments).sort((a, b) => a.start - b.start), overlays: real(byTrack(overlays, timeline.tracks)), texts: byTrack(texts, timeline.tracks),
    }
  }

  private async shot(shot: Segment) {
    const clip = this.clips.get(shot.clipId)!
    const media = clip.kind === 'compound' ? await this.inside(clip.sequence) : this.keyOf(clip)
    if (media === undefined) throw Error('Not known yet.')
    return [clip.kind, media, clip.duration, drawn(shot)]
  }

  /** The whole inside of a compound clip. */
  private inside(sequence = ''): Promise<string | undefined> {
    let known = this.insides.get(sequence)
    if (!known) {
      const timeline = this.scene.otherSequences?.find(({ id }) => id === sequence)?.timeline
      known = !timeline ? Promise.resolve('') : (async () => {
        const { segments, overlays, texts } = this.lists(timeline)
        return digest(JSON.stringify([
          timeline.duration, timeline.ratio, timeline.transition, await Promise.all(segments.map((shot) => this.shot(shot))),
          // An angle is a track, so the tracks inside count.
          await Promise.all(overlays.map(async (shot) => [shot.track, await this.shot(shot)])), texts.map(drawn),
        ]))
      })()
      this.insides.set(sequence, known)
    }
    return known
  }

  /** Nothing while the media of a shot in the part is not known. */
  async signature(part: Part): Promise<string | undefined> {
    const { scene, shots, beats } = this
    const inPart = shots.flatMap((shot, i) => {
      if (!touches(shot, part)) return []
      const before = shots[i - 1]
      // The shot before is seen during the transition.
      return before && (shot.transition ?? scene.transition) !== 'cut' && Math.abs(before.end - shot.start) < tolerance && !touches(before, part) ? [before, shot] : [shot]
    })
    const flashes = inPart.some(({ transition }) => (transition ?? scene.transition) === 'flash')
    // The nearest beat on each side can reach into the part.
    const from = beats.findLastIndex(({ time }) => time <= part.start), to = beats.findIndex(({ time }) => time >= part.end)
    const near = scene.zoom || flashes ? beats.slice(Math.max(0, from), to < 0 ? undefined : to + 1).map(({ time, strength }) => [time, strength]) : []
    try {
      return await digest(JSON.stringify([
        version, this.size, part.frames, frameRate(scene), scene.ratio, scene.background, await this.fill, scene.transition, scene.zoom, near,
        // The last picture depends on where the timeline ends.
        part.end < scene.duration ? 0 : scene.duration,
        await Promise.all(inPart.map((shot) => this.shot(shot))),
        await Promise.all(this.overlays.filter((shot) => touches(shot, part)).map((shot) => this.shot(shot))),
        this.texts.filter((cue) => touches(cue, part)).map(drawn),
      ]))
    } catch {
      return
    }
  }
}
