import type { Mix } from './audio'
import type { TextCue } from './titles'
export type Visual = {
  x?: number
  y?: number
  scale?: number
  scaleX?: number
  scaleY?: number
  linkScale?: boolean
  rotation?: number
  opacity?: number
  fit?: 'fit' | 'fill'
  mirrorX?: boolean
  mirrorY?: boolean
  cropLeft?: number
  cropTop?: number
  cropRight?: number
  cropBottom?: number
  exposure?: number
  contrast?: number
  saturation?: number
  filter?: 'none' | 'vivid' | 'warm' | 'mono'
}

export const visualChannels = ['x', 'y', 'scaleX', 'scaleY', 'rotation', 'opacity'] as const
export type VisualChannel = (typeof visualChannels)[number]
export type VisualKeyframe = { time: number } & Partial<Pick<Visual, VisualChannel>>

export type Beat = { time: number; strength: number; manual?: boolean }
export type Analysis = { beats: Beat[]; bpm: number; peaks: number[]; accents: number[]; sections: number[] }
export type Clip = {
  file?: File
  id: string
  name: string
  kind: 'video' | 'image'
  duration: number
  url: string
  thumb: string
  width: number
  height: number
}
export const transitions = ['cut', 'dissolve', 'flash', 'dip', 'wipe-left', 'wipe-right'] as const
export type Transition = (typeof transitions)[number]
export type Segment = {
  visual?: Visual
  visualKeyframes?: VisualKeyframe[]
  speed?: number
  mix?: Mix
  transition?: Transition
  transitionDuration?: number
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
export type Scene = {
  overlays?: Segment[]
  background?: string
  fps?: number
  resolution?: 720 | 1080
  texts?: TextCue[]
  clips: Clip[]
  segments: Segment[]
  beats: Beat[]
  transition: Transition
  zoom: boolean
  duration: number
  ratio: '16:9' | '9:16' | '1:1'
}
