import { Compositor } from './compositor'
import { exportInWorker, exportScene } from './export-client'
import { holdExport, openExportFile } from './export-file'
import { exportDimensions, type Clip, type EncoderChoice, type Resolution, type Scene, type Segment } from './model'
import {
  Composition,
  disposeVideo,
  loopTime,
  mediaLayers,
  upcomingLayers,
  videoElement,
  type Frame,
  type Layer,
  type Picture,
} from './render-composition'

export type VideoFormat = 'mp4' | 'mov' | 'webm'
export type ExportOptions = {
  /** `part` is for a rendered part of the timeline, which only the preview reads. */
  format?: VideoFormat | 'auto' | 'part'
  bitrate?: number
  /** Only these frames, from the first to the one before the end. */
  frames?: [first: number, end: number]
  encoder?: EncoderChoice
  onVideoBitrate?: (averageBitsPerSecond: number) => void
}

const dismissals = new WeakMap<Blob, () => Promise<void>>()

/** Deletes a finished export from private storage. Call it when the result leaves the screen. */
export const dismissExport = async (blob: Blob) => dismissals.get(blob)?.()

/** The result lives in private storage where the browser has it, until `dismissExport`. */
export async function exportVideo(
  scene: Scene,
  audio: AudioBuffer | null,
  height: Resolution,
  onProgress: (fraction: number) => void,
  signal: AbortSignal,
  options?: ExportOptions,
): Promise<Blob> {
  signal.throwIfAborted()
  const plain = exportScene(scene)
  const length = audio ? Math.min(audio.length, Math.round(scene.duration * audio.sampleRate)) : 0
  const channels = (buffer: AudioBuffer) =>
    Array.from({ length: buffer.numberOfChannels }, (_, index) => buffer.getChannelData(index).subarray(0, length))
  const sound = audio && { sampleRate: audio.sampleRate, length, channels: channels(audio) }
  // The worker gets its own copy of the sound, because sending it away empties the original.
  const copy = sound && { ...sound, channels: sound.channels.map((channel) => channel.slice()) }
  const id = navigator.locks ? crypto.randomUUID() : undefined
  const dismiss = id && (await holdExport(id))
  try {
    let blob = await exportInWorker(plain, copy, height, onProgress, signal, options, id)
    if (!blob) {
      const [{ renderExport }, { elementReaders }] = await Promise.all([
        import('./render-export'),
        import('./media-elements'),
      ])
      blob = await renderExport(plain, sound, height, onProgress, signal, options ?? {}, {
        canvas: document.createElement('canvas'),
        readers: elementReaders,
        open: id ? (extension, bytes) => openExportFile(id + extension, bytes) : undefined,
      })
    }
    if (dismiss) dismissals.set(blob, dismiss)
    return blob
  } catch (error) {
    if (dismiss) await dismiss()
    throw error
  }
}

export const previewQualities = { auto: 'Automatic', full: 'Full', half: 'Half', quarter: 'Quarter' }
export type PreviewQuality = keyof typeof previewQualities

export function previewDimensions(ratio: Scene['ratio'], resolution: Resolution, quality: PreviewQuality) {
  const shortEdge = {
    auto: Math.min(resolution, 1080),
    full: resolution,
    half: Math.max(180, resolution / 2),
    quarter: Math.max(180, resolution / 4),
  }[quality]
  return exportDimensions(ratio, shortEdge)
}

class PreviewAsset {
  private readonly media: HTMLImageElement | HTMLVideoElement
  private poster: HTMLImageElement | undefined
  private playPending = false
  private playBlocked = false

  constructor(
    readonly clip: Clip,
    private readonly onChange: () => void,
  ) {
    if (clip.kind === 'video') {
      const video = videoElement()
      video.loop = true
      for (const event of ['loadedmetadata', 'loadeddata', 'canplay', 'seeked']) {
        video.addEventListener(event, onChange)
      }
      video.addEventListener('error', this.onError)
      this.media = video
    } else {
      const image = new Image()
      image.crossOrigin = 'anonymous'
      image.decoding = 'async'
      image.onload = onChange
      image.onerror = this.onError
      this.media = image
    }
    this.media.src = clip.url
  }

  private onError = () => {
    if (!this.poster && this.clip.thumb && this.clip.thumb !== this.clip.url) {
      const poster = new Image()
      poster.crossOrigin = 'anonymous'
      poster.onload = this.onChange
      poster.onerror = this.onChange
      this.poster = poster
      poster.src = this.clip.thumb
    }
    this.onChange()
  }

  /** Whether a picture is on its way. */
  get busy(): boolean {
    const { media } = this
    if (media instanceof HTMLImageElement) return !media.complete
    return !media.error && (media.seeking || media.readyState < HTMLMediaElement.HAVE_CURRENT_DATA)
  }

  private fallback(): HTMLImageElement | undefined {
    return this.poster?.naturalWidth ? this.poster : undefined
  }

  getPicture(time: number, playing: boolean, speed: number): Picture | undefined {
    const media = this.media
    if (!(media instanceof HTMLVideoElement)) return media.naturalWidth ? media : this.fallback()
    if (media.error) return this.fallback()
    if (playing && media.playbackRate !== speed) {
      try {
        media.playbackRate = speed
      } catch {
        playing = false
      }
    }
    if (!playing) {
      media.pause()
      this.playBlocked = false
    }
    if (media.readyState < HTMLMediaElement.HAVE_METADATA) return undefined
    const drawable = () => (media.readyState >= HTMLMediaElement.HAVE_CURRENT_DATA ? media : undefined)
    if (media.seeking) return drawable()
    const target = loopTime(time, media.duration)
    const tolerance = playing ? (media.paused ? 0.05 : 0.11) : 0.004
    if (Math.abs(media.currentTime - target) > tolerance) {
      media.currentTime = target
      return drawable()
    }
    if (playing && media.paused && !this.playBlocked && !this.playPending) {
      this.playPending = true
      void media
        .play()
        .catch(() => {
          this.playBlocked = true
        })
        .finally(() => {
          this.playPending = false
        })
    }
    return drawable()
  }

  dispose(): void {
    if (this.poster) {
      this.poster.onload = this.poster.onerror = null
      this.poster.removeAttribute('src')
    }
    if (this.media instanceof HTMLVideoElement) {
      for (const event of ['loadedmetadata', 'loadeddata', 'canplay', 'seeked']) {
        this.media.removeEventListener(event, this.onChange)
      }
      this.media.removeEventListener('error', this.onError)
      disposeVideo(this.media)
    } else {
      this.media.onload = this.media.onerror = null
      this.media.removeAttribute('src')
    }
  }
}

/** The angles of a multicamera shot, drawn beside the program. */
export type AngleGrid = { canvas: HTMLCanvasElement; segment: Segment; angles: string[]; columns: number }

export class Preview {
  private readonly compositor: Compositor
  private readonly assets = new Map<string, PreviewAsset>()
  private composition: Composition | undefined
  private scene: Scene | undefined
  private time = 0
  private playing = false
  private peeking = false
  /** The newest time to peek at. It waits until the frame before it is decoded. */
  private waiting: number | undefined
  private redrawRequest = 0
  private paintedShot: string | undefined
  private grid: (AngleGrid & { compositor: Compositor; painted: boolean }) | undefined
  /** Peeking leaves the grid at the playhead. */
  private playhead = 0

  /** `report` gets the reason when a frame cannot be drawn, and an empty text when it can. */
  constructor(
    canvas: HTMLCanvasElement,
    private readonly report: (problem: string) => void,
  ) {
    this.compositor = new Compositor(canvas, this.scheduleRedraw)
  }

  private scheduleRedraw = (): void => {
    if (!this.redrawRequest) {
      this.redrawRequest = requestAnimationFrame(() => {
        this.redrawRequest = 0
        this.render()
        if (this.waiting !== undefined) this.look(this.waiting)
      })
    }
  }

  draw(scene: Scene, time: number, playing: boolean): void {
    if (this.scene !== scene) {
      const previousBackdrop = this.composition?.backdrop
      this.scene = scene
      this.composition = new Composition(scene, previousBackdrop)
      const backdrop = this.composition.backdrop
      if (backdrop && backdrop !== previousBackdrop) {
        void backdrop.ready.then(() => {
          if (this.composition?.backdrop === backdrop) this.scheduleRedraw()
        })
      }
    }
    this.time = this.playhead = time
    this.playing = playing
    this.peeking = false
    this.waiting = undefined
    this.render()
  }

  /** Draws the angles with the next frame, or no longer. */
  showAngles(grid: AngleGrid | undefined): void {
    const same = this.grid?.canvas === grid?.canvas
    if (!same) this.grid?.compositor.dispose()
    this.grid = grid && { ...grid, compositor: same ? this.grid!.compositor : new Compositor(grid.canvas, this.scheduleRedraw), painted: same && this.grid!.painted }
    this.scheduleRedraw()
  }

  /** Shows another time of the scene on the canvas until the next `draw`, one decoded frame at a time. */
  peek(scene: Scene, time: number): void {
    if (this.scene !== scene) this.draw(scene, this.time, false)
    this.look(time)
  }

  private look(time: number): void {
    const busy = [...this.assets.values()].some((asset) => asset.busy)
    this.waiting = busy ? time : undefined
    if (busy) return
    this.time = time
    this.playing = false
    this.peeking = true
    this.render()
  }

  private render(): void {
    const frame = this.composition?.frame(this.time)
    if (!frame) return
    const used = new Set<string>()
    const pictures = new Map<string, Picture | undefined>()
    const assetKey = ({ clip, key }: Layer) => (clip.kind === 'image' ? `image:${clip.id}` : `video:${key}`)
    const load = (layer: Layer, playing: boolean): void => {
      const { clip, time, speed } = layer
      const key = assetKey(layer)
      used.add(key)
      let asset = this.assets.get(key)
      if (!asset || asset.clip.url !== clip.url) {
        asset?.dispose()
        asset = new PreviewAsset(clip, this.scheduleRedraw)
        this.assets.set(key, asset)
      }
      pictures.set(key, asset.getPicture(time, playing, speed))
    }
    const pictureOf = (layer: Layer | undefined) => layer && pictures.get(assetKey(layer))

    for (const layer of mediaLayers(frame)) load(layer, this.playing)
    const { grid } = this, angles = grid && this.composition!.grid(grid.segment, grid.angles, grid.columns, this.playhead)
    // A camera that the program shows is already read.
    for (const layer of angles ? mediaLayers(angles) : []) if (!used.has(assetKey(layer))) load(layer, this.playing)
    if (!this.peeking) for (const layer of upcomingLayers(frame)) if (!used.has(assetKey(layer))) load(layer, false)
    // Until the picture of a shot is there, the last frame stays.
    const has = (layer: Layer | undefined): boolean =>
      !!layer && (layer.clip.kind === 'compound' ? !layer.inner || ready(layer.inner) : !!pictureOf(layer))
    const ready = ({ current, previous, overlays, texts }: Frame): boolean =>
      has(current) || has(previous) || !current || overlays.length > 0 || texts.length > 0
    for (const [key, asset] of this.assets) {
      if (!used.has(key)) {
        asset.dispose()
        this.assets.delete(key)
      }
    }

    // The angles keep their last pictures too.
    const wait = grid?.painted && angles && mediaLayers(angles).some((layer) => !pictureOf(layer) && this.assets.get(assetKey(layer))?.busy)
    if (grid && angles && !wait) {
      try {
        grid.compositor.paint(angles, undefined, undefined, [], pictureOf)
        grid.painted = true
      } catch {
        // The program reports what cannot be drawn.
      }
    }
    if (ready(frame) || !this.paintedShot) {
      try {
        this.compositor.paint(frame, pictureOf(frame.current), pictureOf(frame.previous), frame.overlays.map(pictureOf), pictureOf)
        this.report('')
      } catch (error) {
        this.report(error instanceof Error ? error.message : String(error))
        return
      }
      this.paintedShot = (has(frame.current) ? frame.current : has(frame.previous) ? frame.previous : undefined)?.segment.id
    }
  }

  dispose(): void {
    this.grid?.compositor.dispose()
    this.grid = undefined
    this.scene = undefined
    this.composition = undefined
    this.paintedShot = undefined
    this.waiting = undefined
    cancelAnimationFrame(this.redrawRequest)
    this.redrawRequest = 0
    for (const asset of this.assets.values()) asset.dispose()
    this.assets.clear()
    this.compositor.dispose()
  }
}
