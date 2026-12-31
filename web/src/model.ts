import type { Mix } from './audio'
import type { ColorFilter } from './color'
import type { TextCue } from './titles'

export const blendModes = [
  'normal', 'lighten', 'screen', 'darken', 'multiply', 'overlay', 'soft-light', 'difference',
] as const
export type BlendMode = (typeof blendModes)[number]

export const canvasPatterns = ['checker', 'stripes', 'dots'] as const
export type CanvasPatternName = (typeof canvasPatterns)[number]
export const canvasImageLimit = 3_000_000
export type CanvasFillSettings =
  | { mode: 'blur'; strength: number }
  | { mode: 'image'; src?: string; name?: string }
  | { mode: 'pattern'; pattern: CanvasPatternName }

export type Visual = {
  x?: number
  y?: number
  scale?: number
  scaleX?: number
  scaleY?: number
  linkScale?: boolean
  rotation?: number
  opacity?: number
  blendMode?: BlendMode
  fit?: 'fit' | 'fill'
  mirrorX?: boolean
  mirrorY?: boolean
  cropLeft?: number
  cropTop?: number
  cropRight?: number
  cropBottom?: number
  exposure?: number
  brightness?: number
  contrast?: number
  saturation?: number
  hue?: number
  filter?: ColorFilter
  filterStrength?: number
}

/** How a new overlay lies over the picture. */
export const pipDefaults: Visual = { x: 0.27, y: 0.26, scale: 0.34, fit: 'fit' }

export const visualChannels = ['x', 'y', 'scaleX', 'scaleY', 'rotation', 'opacity'] as const
export type VisualChannel = (typeof visualChannels)[number]
export type VisualKeyframe = { time: number } & Partial<Pick<Visual, VisualChannel>>

export const resolutions = [480, 720, 1080, 1440, 2160] as const
export type Resolution = (typeof resolutions)[number]

export function exportDimensions(ratio: Scene['ratio'], height: number) {
  const longEdge = Math.round((height * 8) / 9) * 2
  return {
    width: ratio === '16:9' ? longEdge : height,
    height: ratio === '9:16' ? longEdge : height,
  }
}

const exportRates = [24, 25, 30, 60]
/** Times that were added up from frames, and the stamps of pictures, are rounded by less than this. */
export const hair = 0.0005

/** The frame rate of an export. */
export const frameRate = ({ fps }: Pick<Scene, 'fps'>) => (fps && exportRates.includes(fps) ? fps : 30)

/**
 * The number of the whole picture at a time. Two millionths of a second more than the time, so that every point that the
 * playhead rests on, up to a millionth short of its picture, counts as that picture.
 */
export const pictureAt = (fps: number, time: number) => Math.floor((time + 2e-6) * fps)

/** The frame of an export at a time of the project. Times that were read from the state are rounded to a thousandth. */
export const frameAt = (scene: Pick<Scene, 'fps' | 'duration'>, time: number) => {
  const fps = frameRate(scene)
  return Math.min(Math.floor((time + 0.000501) * fps), Math.ceil(scene.duration * fps) - 1)
}

/** Which encoder an export asks the browser for. */
export const encoders = {
  'no-preference': 'Automatic',
  'prefer-hardware': 'Graphics card',
  'prefer-software': 'Processor',
}
export type EncoderChoice = keyof typeof encoders

const videoBitrates = { 480: 2_000_000, 720: 4_000_000, 1080: 8_000_000, 1440: 16_000_000, 2160: 35_000_000 }
export const defaultVideoBitrate = (height: Resolution) => videoBitrates[height]

/** The bitrate that an export of this height aims at. */
export const videoBitrate = (quality: 'auto' | 'small' | 'high', height: Resolution) =>
  defaultVideoBitrate(height) * { auto: 1, small: 0.5, high: 1.5 }[quality]

export type Beat = { time: number; strength: number; manual?: boolean }
export type Analysis = { beats: Beat[]; bpm: number; peaks: number[]; accents: number[]; sections: number[] }
export type Clip = {
  file?: File
  id: string
  name: string
  kind: 'video' | 'image' | 'compound'
  /** The timeline that a compound clip shows. It has no file. */
  sequence?: string
  duration: number
  url: string
  thumb: string
  width: number
  height: number
}
export const transitions = ['cut', 'dissolve', 'flash', 'dip', 'wipe-left', 'wipe-right'] as const
export type Transition = (typeof transitions)[number]
export const trackKinds = ['main', 'overlay', 'title', 'caption', 'audio'] as const
export type TrackKind = (typeof trackKinds)[number]
/** `hidden` stops drawing and `muted` stops sound. */
export type Track = { id: string; kind: TrackKind; hidden?: boolean; muted?: boolean; locked?: boolean }
/** Which items move with the shots of the main track. */
export type Follow = { text: boolean; audio: boolean; overlay: boolean }
/** A line over the preview, at a share of the canvas width (x) or height (y). */
export type Guide = { id: string; axis: 'x' | 'y'; at: number }
/** What an item on any track can have. Shots on the main track have no `track`. */
export type TrackItem = { track?: string; group?: string; disabled?: boolean; locked?: boolean }
export type Segment = TrackItem & {
  visual?: Visual
  visualKeyframes?: VisualKeyframe[]
  speed?: number
  mix?: Mix
  transition?: Transition
  transitionDuration?: number
  /** The track of a multicamera timeline that is shown. */
  angle?: string
  id: string
  clipId: string
  start: number
  end: number
  offset: number
  locked: boolean
}
export type CutOptions = {
  every: 1 | 2 | 4 | 8
  strongOnly: boolean
  minDuration: number
  maxDuration: number
  seed: number
}
/** What a scene needs of another timeline: the inside of a compound clip. */
export type InnerTimeline = { id: string; timeline: Omit<Scene, 'clips' | 'otherSequences'> }
export type Scene = {
  otherSequences?: InnerTimeline[]
  /** One main track. The others run from bottom to top within their kind, and sound from the top row down. */
  tracks?: Track[]
  overlays?: Segment[]
  background?: string
  canvasFill?: CanvasFillSettings
  fps?: number
  resolution?: Resolution
  texts?: TextCue[]
  clips: Clip[]
  segments: Segment[]
  beats: Beat[]
  transition: Transition
  zoom: boolean
  duration: number
  ratio: '16:9' | '9:16' | '1:1'
}
