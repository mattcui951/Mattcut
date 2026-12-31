import { Compositor } from './compositor'
import { exportInWorker, exportScene } from './export-client'
import { holdExport, openExportFile } from './export-file'
import { partLength } from './signatures'
import { exportDimensions, type Clip, type EncoderChoice, type Resolution, type Scene, type Segment } from './model'
import {
  BACKGROUND,
  Composition,
  disposeVideo,
  loopTime,
  mediaLayers,
  outside,
  upcomingLayers,
  videoElement,
  visualDefaults,
  type Frame,
  type HeldPicture,
  type Layer,
  type Picture,
  type Range,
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

/** What the preview may show instead of the originals: small copies of videos, and rendered parts of the timeline. */
export type Sources = {
  /** The name of the copy to show for a clip. */
  copyOf: (clip: Clip) => string | undefined
  /** The rendered part that shows this time in at least this size. */
  partAt?: (scene: Scene, time: number, width: number, height: number) => { name: string; start: number; end: number } | undefined
  take: (name: string) => { url: string; free: () => void }
  /** Gets the name of a file that cannot be played. */
  failed: (name: string) => void
  /** The file of a clip itself could not be loaded. */
  unreadable?: () => void
}

/** Times that were added up from frames, and the stamps of pictures, are rounded by less than this. */
const hair = 0.0005
/** Whether a picture with this stamp and length belongs to what may be seen of its source. */
export const belongs = (stamp: number, length: number, { from, until }: Range) =>
  stamp + length > from + hair && stamp < Math.max(until - hair, from + 2 * hair)
/** The stamp of a repeating source, in the turn that is nearest to the wanted time. */
export function inTurn(stamp: number, time: number, duration: number): number {
  if (!Number.isFinite(duration) || duration <= 0) return stamp
  const off = stamp - loopTime(time, duration)
  return time + off - Math.round(off / duration) * duration
}

class PreviewAsset {
  private readonly media: HTMLImageElement | HTMLVideoElement
  private poster: HTMLImageElement | undefined
  private playPending = false
  private playBlocked = false
  /** The last picture that belonged to its shot. The object stays the same, so that it keeps its texture. */
  private readonly held: HeldPicture = { videoWidth: 0, videoHeight: 0, frame: undefined }
  /** What the pictures of the running playback are checked against. */
  private asked: (Range & { time: number; speed: number }) | undefined
  private seen = false
  private patience: number | undefined
  private impatient = false
  /** Whether it ran and was not sought at rest since: a paused video can show the picture before its time. */
  private ran = false
  /** Since when no picture belonged to the shot, and how often one was looked at after the jump that this led to. */
  private wrongSince: number | undefined
  private looks: number | undefined
  /** The stamp of the nearest picture in a file that has none for the shot. */
  private nearest: number | undefined
  /** Whether it has pictures, but none that may be seen now. */
  waits = false

  private readonly file: { url: string; free: () => void } | undefined

  /** `name` is that of a file to show instead of the clip's own. */
  constructor(
    readonly clip: Clip,
    private readonly onChange: () => void,
    readonly name?: string,
    private readonly sources?: Sources,
  ) {
    this.file = name === undefined ? undefined : sources?.take(name)
    if (clip.kind === 'video') {
      const video = videoElement()
      // A copy can end before the sound of its clip does. Its last picture then stays.
      video.loop = !this.file
      for (const event of ['loadedmetadata', 'loadeddata', 'canplay', 'seeked']) {
        video.addEventListener(event, onChange)
      }
      video.addEventListener('error', this.onError)
      // A browser may load the first picture only after a seek or play, so the wait for it ends.
      video.addEventListener('loadedmetadata', () => (this.patience = window.setTimeout(() => ((this.impatient = true), onChange()), 1000)), {
        once: true,
      })
      this.media = video
    } else {
      const image = new Image()
      image.crossOrigin = 'anonymous'
      image.decoding = 'async'
      image.onload = onChange
      image.onerror = this.onError
      this.media = image
    }
    this.media.src = this.file?.url ?? clip.url
  }

  private onError = () => {
    if (this.name !== undefined) {
      this.sources?.failed(this.name)
      return
    }
    this.sources?.unreadable?.()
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

  /** Whether this will never have more than a poster. */
  get hopeless(): boolean {
    return this.name === undefined && this.media instanceof HTMLVideoElement && !!this.media.error
  }

  private fallback(): HTMLImageElement | undefined {
    return this.poster?.naturalWidth ? this.poster : undefined
  }

  /** Lets go of the picture that is kept. */
  private forget(): void {
    this.held.frame?.close()
    this.held.frame = this.wrongSince = this.looks = undefined
  }

  /** The picture of a running video if it belongs to the shot, else the last one that did. The clock of a video is not that of the timeline. */
  private checked(media: HTMLVideoElement, time: number, target: number, range: Range): Picture | undefined {
    const { held } = this
    if (media.readyState >= HTMLMediaElement.HAVE_CURRENT_DATA) {
      let frame: VideoFrame | undefined
      try {
        frame = new VideoFrame(media)
      } catch {
        // shortcut: the time that the video reports can be behind its picture, read the stamp where the browser gives one
      }
      const stamp = frame ? frame.timestamp / 1e6 : media.currentTime
      // A rendered part has no address of its own and does not repeat.
      const turn = !this.file ? media.duration : this.clip.url ? this.clip.duration : Infinity
      if (!belongs(inTurn(stamp, time, turn), (frame?.duration ?? 0) / 1e6, range) && stamp !== this.nearest) {
        const now = performance.now()
        this.wrongSince ??= now
        if (this.looks !== undefined && !media.seeking && ++this.looks === 2) this.nearest = stamp
        else {
          frame?.close()
          if (this.looks === undefined && now - this.wrongSince > 250) {
            media.currentTime = target
            this.looks = 0
          }
          this.waits = !held.frame
          return held.frame && held
        }
      }
      this.forget()
      if (!frame) return media
      return Object.assign(held, { videoWidth: media.videoWidth, videoHeight: media.videoHeight, frame })
    }
    this.waits = this.seen && !held.frame
    return held.frame && held
  }

  /** While it plays, only pictures in `range` are given. */
  getPicture(time: number, playing: boolean, speed: number, range: Range = outside): Picture | undefined {
    const media = this.media, { asked } = this
    // The last picture of a pass stands for a transition. Running on, the video would begin again.
    const still = playing && range.held
    this.waits = false
    if (!playing) this.forget()
    else {
      const other = asked?.from !== range.from || asked.until !== range.until
      if (other) this.nearest = undefined
      if (other || asked.speed !== speed || time < asked.time || time > asked.time + speed) this.forget()
      this.asked = { from: range.from, until: range.until, time, speed }
    }
    const running = playing
    if (playing && !still) this.ran = true
    if (!(media instanceof HTMLVideoElement)) return media.naturalWidth ? media : this.fallback()
    if (media.error) return this.fallback()
    if (playing && media.playbackRate !== speed) {
      try {
        media.playbackRate = speed
      } catch {
        playing = false
      }
    }
    if (!playing || still) {
      media.pause()
      this.playBlocked = false
    }
    if (media.readyState < HTMLMediaElement.HAVE_METADATA) return undefined
    this.seen ||= media.readyState >= HTMLMediaElement.HAVE_CURRENT_DATA
    // A seek before the first picture is there can leave the element without one for good.
    if (!this.seen && !this.impatient) return undefined
    // A hair later, because a time that was added up from frames can lie just before the frame that it means.
    const target = Math.min(loopTime(time, this.file ? this.clip.duration : media.duration) + hair, media.duration)
    const drawable = () => (running ? this.checked(media, time, target, range) : media.readyState >= HTMLMediaElement.HAVE_CURRENT_DATA ? media : undefined)
    if (media.seeking) return drawable()
    const tolerance = playing && !still ? (media.paused ? 0.05 : 0.11) : 0.004
    if (Math.abs(media.currentTime - target) > tolerance || (!running && this.ran)) {
      if (!running) this.ran = false
      media.currentTime = target
      return drawable()
    }
    if (playing && !still && media.paused && !(this.file && media.duration - target < 0.02) && !this.playBlocked && !this.playPending) {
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
    this.forget()
    window.clearTimeout(this.patience)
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
    this.file?.free()
  }
}

/** Another source that is loaded beside the one on screen, to change over without an empty picture. */
class Successor {
  private lead = 0.3

  /** During playback it waits paused at `aim`, a little ahead, until the playhead comes there. */
  constructor(
    readonly asset: PreviewAsset,
    private aim?: number,
  ) {}

  /** Loads the picture, and tells whether it can take over now. */
  arrives(time: number, playing: boolean, speed: number): boolean {
    const { asset } = this
    if (asset.hopeless) return true
    if (!playing) {
      this.aim = undefined
      return !!asset.getPicture(time, false, speed) && !asset.busy
    }
    this.aim ??= time + this.lead * speed
    const there = !!asset.getPicture(this.aim, false, speed) && !asset.busy
    // Half a picture early is as good as half a picture late.
    if (time + 0.008 * speed < this.aim) return false
    if (there && time < this.aim + 0.1 * speed) return true
    this.lead = Math.min(4, this.lead * 2)
    this.aim = undefined
    return false
  }
}
type Slot = { asset: PreviewAsset; next?: Successor }
/** A frame with one picture that fills it. */
const wholePicture = (clip: Clip): Frame => ({
  current: { clip, key: '', speed: 1, time: 0, from: 0, until: Infinity, segment: { id: clip.id, clipId: clip.id, start: 0, end: 1, offset: 0, locked: false }, visual: { ...visualDefaults, scaleX: 1, scaleY: 1 } },
  previous: undefined, next: undefined, overlays: [], transition: 'cut', mix: 1, zoom: 1, flash: 0, background: BACKGROUND, texts: [], time: 0,
})

/** The angles of a multicamera shot, drawn beside the program. */
export type AngleGrid = { canvas: HTMLCanvasElement; segment: Segment; angles: string[]; columns: number }

export class Preview {
  private readonly compositor: Compositor
  private readonly assets = new Map<string, Slot>()
  /** Rendered parts, the one on screen and those that are loaded ahead. */
  private readonly parts = new Map<string, Successor>()
  private shownPart: string | undefined
  /** Whether a rendered part is still on the canvas, because the pictures after it are on their way. */
  private leaving = false
  private composition: Composition | undefined
  private scene: Scene | undefined
  private time = 0
  private playing = false
  private peeking = false
  /** The newest time to peek at. It waits until the frame before it is decoded. */
  private waiting: number | undefined
  private redrawRequest = 0
  private paintedShot: string | undefined
  private painted = false
  private grid: (AngleGrid & { compositor: Compositor; painted: boolean }) | undefined
  /** Peeking leaves the grid at the playhead. */
  private playhead = 0

  /** `report` gets the reason when a frame cannot be drawn, and an empty text when it can. */
  constructor(
    private readonly canvas: HTMLCanvasElement,
    private readonly report: (problem: string) => void,
    private readonly sources?: Sources,
  ) {
    this.compositor = new Compositor(canvas, this.scheduleRedraw)
  }

  /** Draws again with the next frame. */
  readonly scheduleRedraw = (): void => {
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
    const busy = [...this.assets.values()].some(({ asset }) => asset.busy)
    this.waiting = busy ? time : undefined
    if (busy) return
    this.time = time
    this.playing = false
    this.peeking = true
    this.render()
  }

  /** The rendered part that shows a time of the running playback. */
  private partAt(time: number) {
    const { scene, canvas } = this
    return this.playing && !this.peeking && !this.grid && time < scene!.duration ? this.sources?.partAt?.(scene!, time, canvas.width, canvas.height) : undefined
  }

  /** Paints the rendered part at this time, if it is loaded. Loads the next one ahead, and tells where it begins. */
  private renderPart(): { part?: { end: number }; next?: { start: number } } {
    const now = this.partAt(this.time), used = new Set<string>()
    const load = ({ name, start, end }: NonNullable<typeof now>, aim?: number) => {
      used.add(name)
      let one = this.parts.get(name)
      if (!one) {
        const clip: Clip = { id: name, name, kind: 'video', duration: end - start, url: '', thumb: '', width: 0, height: 0 }
        this.parts.set(name, (one = new Successor(new PreviewAsset(clip, this.scheduleRedraw, name, this.sources), aim)))
      }
      return one
    }
    let shown = false
    if (now) {
      const part = load(now), time = this.time - now.start
      if (this.shownPart === now.name || part.arrives(time, true, 1)) {
        // The pictures of a part must not run over the cuts inside it either.
        const { from, until } = this.composition!.edges(this.time, { from: now.start, until: now.end })
        const picture = part.asset.getPicture(time, true, 1, { from: from - now.start, until: until - now.start })
        if (picture) {
          try {
            this.compositor.paint(wholePicture(part.asset.clip), picture, undefined, [], () => picture)
            this.report('')
          } catch (error) {
            this.report(error instanceof Error ? error.message : String(error))
          }
          this.paintedShot = now.name
          this.painted = true
        } else this.keep()
        // While there is no picture, the last one stays, as with a shot.
        shown = true
      }
    }
    this.shownPart = shown ? now!.name : undefined
    const after = this.playing ? this.partAt(now ? now.end : (Math.floor(this.time / partLength) + 1) * partLength) : undefined
    if (after && after.name !== now?.name) load(after, 0).asset.getPicture(0, false, 1)
    for (const [name, { asset }] of this.parts)
      if (!used.has(name)) {
        asset.dispose()
        this.parts.delete(name)
      }
    return { part: shown ? now : undefined, next: after }
  }

  private render(): void {
    if (!this.composition) return
    const { part, next } = this.renderPart()
    // The pictures after a part are loaded while it is on screen, unless another part follows.
    const frame = this.composition.frame(part ? part.end : this.time, { ...outside, until: (!part && next?.start) || Infinity }), live = !part
    const skip = part && (part.end >= this.scene!.duration - 1e-6 || !!this.partAt(part.end))
    const used = new Set<string>()
    const pictures = new Map<string, Picture | undefined>()
    const assetKey = ({ clip, key }: Layer) => (clip.kind === 'image' ? `image:${clip.id}` : `video:${key}`)
    const load = (layer: Layer, playing: boolean): void => {
      const { clip, time, speed } = layer
      const key = assetKey(layer)
      used.add(key)
      const name = clip.kind === 'video' ? this.sources?.copyOf(clip) : undefined
      const open = () => new PreviewAsset(clip, this.scheduleRedraw, name, this.sources)
      let slot = this.assets.get(key)
      if (!slot || slot.asset.clip.url !== clip.url) {
        this.close(slot)
        slot = { asset: open() }
        this.assets.set(key, slot)
      }
      if (slot.asset.name === name) {
        slot.next?.asset.dispose()
        slot.next = undefined
      } else {
        if (!slot.next || slot.next.asset.name !== name) {
          slot.next?.asset.dispose()
          slot.next = new Successor(open())
        }
        if (slot.next.arrives(time, playing, speed)) {
          slot.asset.dispose()
          slot.asset = slot.next.asset
          slot.next = undefined
        }
      }
      pictures.set(key, slot.asset.getPicture(time, playing, speed, layer))
    }
    const pictureOf = (layer: Layer | undefined) => layer && pictures.get(assetKey(layer))

    if (!skip) for (const layer of mediaLayers(frame)) load(layer, live && this.playing)
    const { grid } = this, angles = grid && this.composition!.grid(grid.segment, grid.angles, grid.columns, this.playhead)
    // A camera that the program shows is already read.
    for (const layer of angles ? mediaLayers(angles) : []) if (!used.has(assetKey(layer))) load(layer, this.playing)
    if (!this.peeking && live) for (const layer of upcomingLayers(frame)) if (!used.has(assetKey(layer))) load(layer, false)
    // Until the picture of a shot is there, the last frame stays.
    const has = (layer: Layer | undefined): boolean =>
      !!layer && (layer.clip.kind === 'compound' ? !layer.inner || ready(layer.inner) : !!pictureOf(layer))
    const ready = ({ current, previous, overlays, texts }: Frame): boolean =>
      has(current) || has(previous) || !current || overlays.length > 0 || texts.length > 0
    const waits = (layer: Layer) => !!this.assets.get(assetKey(layer))?.asset.waits
    const coming = (layer: Layer) => !pictureOf(layer) && !!this.assets.get(assetKey(layer))?.asset.busy
    for (const [key, slot] of this.assets) {
      if (!used.has(key)) {
        this.close(slot)
        this.assets.delete(key)
      }
    }
    if (part) {
      this.leaving = true
      return
    }
    // After a part its last picture stays until every live one is there. They were loaded for its end, so a stop inside it needs others.
    if (this.leaving && mediaLayers(frame).some((layer) => (!this.playing || !pictureOf(layer)) && this.assets.get(assetKey(layer))?.asset.busy)) {
      this.keep()
      return
    }
    const held = mediaLayers(frame).some((layer) => waits(layer) || (!this.playing && coming(layer)))
    this.leaving &&= held

    // The angles keep their last pictures too.
    const wait = grid?.painted && angles && mediaLayers(angles).some((layer) => waits(layer) || coming(layer))
    if (grid && angles && !wait) {
      try {
        grid.compositor.paint(angles, undefined, undefined, [], pictureOf)
        grid.painted = true
      } catch {
        // The program reports what cannot be drawn.
      }
    }
    // A video without a picture of its shot holds the whole frame, so that nothing on it runs ahead.
    if (held && this.painted) this.keep()
    else if (ready(frame) || !this.paintedShot) {
      try {
        this.compositor.paint(frame, pictureOf(frame.current), pictureOf(frame.previous), frame.overlays.map(pictureOf), pictureOf)
        this.report('')
      } catch (error) {
        this.report(error instanceof Error ? error.message : String(error))
        return
      }
      this.painted = true
      this.paintedShot = (has(frame.current) ? frame.current : has(frame.previous) ? frame.previous : undefined)?.segment.id
    } else this.keep()
  }

  /** The last frame stays on the canvas, also when its size has changed. */
  private keep(): void {
    try {
      this.compositor.keep()
    } catch (error) {
      this.report(error instanceof Error ? error.message : String(error))
    }
  }

  private close(slot: Slot | undefined) {
    slot?.asset.dispose()
    slot?.next?.asset.dispose()
  }

  dispose(): void {
    this.grid?.compositor.dispose()
    this.grid = undefined
    this.scene = undefined
    this.composition = undefined
    this.paintedShot = undefined
    this.painted = false
    this.waiting = undefined
    cancelAnimationFrame(this.redrawRequest)
    this.redrawRequest = 0
    for (const slot of this.assets.values()) this.close(slot)
    this.assets.clear()
    for (const { asset } of this.parts.values()) asset.dispose()
    this.parts.clear()
    this.compositor.dispose()
  }
}
