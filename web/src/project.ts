import type { Analysis, Clip, CutOptions, Follow, Guide, Scene, Segment, Track } from './model'
import { analyzeInWorker, planCuts } from './beats'
import type { AudioItem, Mix } from './audio'
import { filesIn, formatVersion, newerVersion, packageProject, unpackProject } from './portable'
import { mainTrack, tolerance, upgradeTimeline, type OldTimeline } from './tracks'
import { mediaForStorage, restoreMedia } from './links'
import { footage, opened, outside } from './compounds'
import { deletedAt, keptFor, takeBack, throwAway } from './trash'
import { isDesktop } from './popover'
import { pace } from './pace'
import { link } from './same-file'
import { filesOf, Versions, type SavedProject } from './versions'

export type Media = Clip & {
  file?: File
  offline?: boolean
  linked?: FileSystemFileHandle
  linkedIdentity?: { name: string; size: number; digest: string }
}
export type Song = { name: string; file?: File; buffer: AudioBuffer; analysis: Analysis }
export type TimelineData = Omit<Scene, 'clips' | 'otherSequences'> & {
  audio?: AudioItem[]
  musicMix?: Mix
  markers?: number[]
  markerDetails?: { time: number; name: string; color: string }[]
  stillSeconds?: number
  frameStep?: number
  guides?: Guide[]
  tracks: Track[]
  /** The main track closes its gaps. */
  magnet: boolean
  follow: Follow
  song: Song | null
  options: CutOptions
  emphasis: 'all' | 'strong' | 'bass' | 'sections'
}
export type SequenceInfo = {
  id: string
  name: string
  playhead: number
  /** The inside of a compound clip. */
  compound?: true
  /** Every overlay track is a camera. Only the track `sound` is heard. */
  multicam?: { sound: string }
}
/** The shot that a compound was opened from, on its timeline. */
export type Way = { sequence: string; shot: string }
export type Sequence = SequenceInfo & { timeline: TimelineData }
export type Project = TimelineData & {
  id: string
  /** The draft from before the update that this project was made from. */
  upgradedFrom?: string
  name: string
  clips: Media[]
  /** `path` leads from the outer timeline to the open compound. It is not saved. */
  activeSequence?: SequenceInfo & { index: number; path?: Way[] }
  otherSequences?: Sequence[]
}
export const emptyAnalysis: Analysis = { beats: [], peaks: [], bpm: 0, accents: [], sections: [] }
export const uid = () => crypto.randomUUID()
export const clock = (v: number) =>
  [Math.floor(v / 60), Math.floor(v % 60)].map((n) => String(n).padStart(2, '0')).join(':')
export const seconds = (v: number) => Number(v.toFixed(2)) + 's'
export const blank = (): Project => ({
  id: uid(),
  name: 'Untitled edit',
  clips: [],
  song: null,
  segments: [],
  beats: [],
  duration: 0,
  ratio: '16:9',
  transition: 'cut',
  zoom: false,
  emphasis: 'all',
  tracks: [mainTrack()],
  magnet: true,
  follow: { text: true, audio: true, overlay: true },
  options: { every: 4, strongOnly: false, minDuration: 0.2, maxDuration: 8, seed: 0 },
})
/** The shot at this time, nothing inside a gap, and the last shot after the end. */
export function atTime(segments: Segment[], time: number): Segment | undefined {
  let lo = 0,
    hi = segments.length
  while (lo < hi) {
    const i = (lo + hi) >>> 1
    if (segments[i].end <= time) lo = i + 1
    else hi = i
  }
  const found = segments[Math.min(lo, segments.length - 1)]
  return found && found.start - time > tolerance ? undefined : found
}
export const clamp = (n: number, a: number, b: number) => Math.min(b, Math.max(a, n))
export function recut(p: Project, keep = true): Project {
  if (!footage(p).length || !p.song) return p
  const { analysis } = p.song
  const highlights =
    p.emphasis === 'bass' ? analysis.accents : p.emphasis === 'sections' ? analysis.sections : null
  const beats = highlights
    ? [
        ...highlights.map((time) => ({ time, strength: 1, manual: false })),
        ...p.beats.filter((b) => b.manual),
      ]
    : p.beats
  const opts = { ...p.options, strongOnly: p.emphasis === 'strong' }
  const duration = p.song.buffer.duration
  const layers = new Set(p.overlays?.map(({ id }) => id))
  const segments = planCuts(p.clips, duration, beats, opts, keep ? p.segments : [])
    // A shot that was moved to an overlay track keeps its id, which a new cut must not take.
    .map((s) => (layers.has(s.id) ? { ...s, id: uid() } : s))
  return { ...p, duration, segments }
}
function ready(el: HTMLMediaElement, event: string) {
  return new Promise<void>((ok, bad) => {
    const timer = setTimeout(() => finish(false), 20000)
    const success = () => finish(true),
      fail = () => finish(false)
    function finish(valid: boolean) {
      clearTimeout(timer)
      el.removeEventListener(event, success)
      el.removeEventListener('error', fail)
      if (valid) ok()
      else bad(new Error('Unsupported or damaged video. Try MP4 with H.264.'))
    }
    el.addEventListener(event, success)
    el.addEventListener('error', fail)
  })
}
export async function loadMedia(file: File): Promise<Media> {
  const common = { file, id: uid(), url: URL.createObjectURL(file), name: file.name }
  const canvas = document.createElement('canvas')
  function poster(source: CanvasImageSource, w: number, h: number) {
    if (!w || !h) throw Error('Missing video frames.')
    canvas.width = 400
    canvas.height = 225
    const scale = Math.max(400 / w, 225 / h)
    canvas
      .getContext('2d')!
      .drawImage(source, (400 - w * scale) / 2, (225 - h * scale) / 2, w * scale, h * scale)
    return canvas.toDataURL('image/jpeg', 0.85)
  }
  try {
    if (file.type.startsWith('image/') || /\.(png|jpe?g|webp|avif)$/i.test(file.name)) {
      const img = new Image()
      img.src = common.url
      await img.decode()
      return {
        ...common,
        kind: 'image',
        width: img.width,
        height: img.height,
        duration: 5,
        thumb: poster(img, img.width, img.height),
      }
    }
    const el = document.createElement('video')
    el.preload = 'auto'
    el.muted = true
    el.playsInline = true
    const wait = ready(el, 'loadeddata')
    el.src = common.url
    await wait
    if (!isFinite(el.duration) || el.duration < 0.04) throw Error('Video duration is unavailable.')
    const seek = ready(el, 'seeked')
    el.currentTime = Math.min(0.4, el.duration / 3)
    await seek
    const result: Media = {
      ...common,
      kind: 'video',
      width: el.videoWidth,
      height: el.videoHeight,
      duration: el.duration,
      thumb: poster(el, el.videoWidth, el.videoHeight),
    }
    el.removeAttribute('src')
    el.load()
    return result
  } catch (e) {
    URL.revokeObjectURL(common.url)
    throw e
  }
}
async function decode(file?: File) {
  const bytes = file ? await file.arrayBuffer() : await (await fetch('/mattcut/demo/beat.wav')).arrayBuffer()
  const ctx = new OfflineAudioContext(2, 1, 44100)
  const audio = await ctx.decodeAudioData(bytes)
  if (!audio.duration) throw Error('Audio contains no samples.')
  return audio
}
export async function loadSong(file?: File): Promise<Song> {
  const buffer = await decode(file)
  return { name: file?.name ?? 'First Light.wav', file, buffer, analysis: await analyzeInWorker(buffer) }
}
const sampleClips = ['Alpenglow', 'Snake River', 'Moulton Barn', 'Oxbow Bend'], sampleMedia = '/mattcut/demo/'
/** The sample project with these sources and this music. */
function sampleOf(clips: Media[], song: Song | null): Project {
  const base = { ...blank(), name: 'Teton Sunrise', song, clips }
  if (song) return recut({ ...base, beats: song.analysis.beats })
  return {
    ...base,
    duration: 16,
    segments: Array.from({ length: 8 }, (_, i) => ({
      id: uid(),
      clipId: clips[i % 4].id,
      start: i * 2,
      end: i * 2 + 2,
      locked: false,
      offset: 0,
    })),
  }
}
const hasSampleClips = ({ clips }: Project) => clips.length === sampleClips.length && clips.every(({ file, linked, name, url }, i) =>
  !file && !linked && name.startsWith(sampleClips[i] + '.') && url.startsWith(`${sampleMedia}${i + 1}.`))
let bundled: Promise<Song> | undefined
/** The music of the sample, which is read and analyzed once at most. */
const bundledSong = () => (bundled ??= loadSong().catch((error) => {
  bundled = undefined
  throw error
}))
/** The music that the sample of this project was made with. Without an answer nobody can tell. */
export async function sampleSong(p: Project): Promise<Song | null | undefined> {
  if (hasSampleClips(p)) return p.song?.file ? bundledSong().catch(() => undefined) : p.song
}
/** The same sample for a project that has its sources, or nothing for any other project. `music` is what `sampleSong` gave, for a project with an own soundtrack. */
export function sampleFor(p: Project, music?: Song | null) {
  const song = p.song?.file ? music : p.song
  // Only a browser that cannot decode music makes the sample without it.
  if (hasSampleClips(p) && (song || (song === null && typeof OfflineAudioContext === 'undefined'))) return sampleOf(p.clips, song)
}
export async function demo() {
  const song = typeof OfflineAudioContext === 'undefined' ? null : await bundledSong()
  const clips: Media[] = await Promise.all(
    sampleClips.map(async (name, i) => {
      const base = sampleMedia + (i + 1),
        video = document.createElement('video')
      const wait = ready(video, 'loadedmetadata')
      video.preload = 'metadata'
      video.src = base + '.mp4'
      try {
        await wait
      } catch {
        // Some media backends omit the session cookie on video byte requests.
        // Keep the private site locked and open the corresponding sample still.
        if (!document.querySelector('meta[name="mattcut-access"][content="private"]'))
          throw Error('The sample video could not be loaded.')
        const image = new Image()
        image.src = base + '.jpg'
        await image.decode()
        return {
          id: uid(), kind: 'image' as const, name: name + '.jpg', duration: 5,
          url: base + '.jpg', thumb: base + '.jpg',
          width: image.naturalWidth, height: image.naturalHeight,
        }
      }
      return {
        id: uid(),
        kind: 'video' as const,
        name: name + '.mp4',
        duration: video.duration,
        url: base + '.mp4',
        thumb: base + '.jpg',
        width: video.videoWidth,
        height: video.videoHeight,
      }
    }),
  )
  return sampleOf(clips, song)
}

type SavedSong = Omit<Song, 'buffer'>
type SavedSequence = Omit<Sequence, 'timeline'> & {
  timeline: Omit<TimelineData, 'song'> & { song: SavedSong | null }
}
type Saved = Omit<Project, 'song' | 'otherSequences'> & {
  song: SavedSong | null
  otherSequences?: SavedSequence[]
  updated: number
  formatVersion?: number
  /** How often the project changed. Older records have none. */
  revision?: number
}
type DraftInfo = Pick<Saved, 'id' | 'name' | 'updated' | 'upgradedFrom'> & { revision?: number; formatVersion?: number }
/** MattCut 1.2.0 finds projects only by an index on `updated`, and would damage newer ones. So they are stored with their time as `changed`. */
const hide = <T extends { updated: number }>({ updated, ...record }: T) => ({ ...record, changed: updated })
/** A record as the rest of MattCut knows it, whichever field it was stored with. */
const show = <T extends { updated: number }>({ changed, ...record }: Partial<T> & { changed?: number }) => ({ updated: changed, ...record }) as T
function saveSong(song: Song | null): SavedSong | null {
  return song && { file: song.file, name: song.name, analysis: song.analysis }
}
let opening: Promise<IDBDatabase> | undefined
function db() {
  if (!opening)
    opening = new Promise<IDBDatabase>((ok, bad) => {
      const req = indexedDB.open('mattcut-studio', 1)
      req.onupgradeneeded = () => {
        const s = req.result.createObjectStore('projects', { keyPath: 'id' })
        // Only for MattCut 1.2.0.
        s.createIndex('recent', 'updated')
      }
      req.onsuccess = () => {
        // The browser closes it after an error of its storage.
        req.result.onclose = () => { opening = undefined }
        ok(req.result)
      }
      req.onerror = () => bad(req.error)
    }).catch((error) => {
      // The next try opens it anew.
      opening = undefined
      throw error
    })
  return opening
}
// Keep only the latest pending edit per draft. Some browser profiles support
// IndexedDB but reject Blob and File values. They can store a binary project.
const saves = new Map<string, Promise<string | undefined>>()
const queued = new Map<string, { project: Project; revision: number; byCommand: boolean }>()
let binaryOnly = false
/** Projects deleted here. A late save must not bring them back. */
const gone = new Set<string>()
/** Stores a project. `byCommand` says who made its last change. Returns what a person should know. */
export async function saveProject(p: Project, revision = 0, byCommand = false): Promise<string | undefined> {
  if (gone.has(p.id)) return
  queued.set(p.id, { project: p, revision, byCommand })
  const running = saves.get(p.id)
  if (running) return running
  const write = async () => {
    let message: string | undefined
    try {
      while (queued.has(p.id)) {
        const next = queued.get(p.id)!
        queued.delete(p.id)
        try {
          message = (await writeProject(next.project, next.revision, next.byCommand)) ?? message
        } catch (e) {
          if (!queued.has(p.id)) throw e
        }
      }
      return message
    } finally {
      saves.delete(p.id)
    }
  }
  const job = write()
  saves.set(p.id, job)
  return job
}
type BinaryDraft = DraftInfo & { packed: ArrayBuffer }
/** A project as it is stored. */
export function recordOf(open: Project, revision: number): Saved & { revision: number } {
  const p = outside(open)
  return {
    ...p,
    clips: p.clips.map(mediaForStorage),
    updated: Date.now(),
    formatVersion,
    revision,
    song: saveSong(p.song),
    otherSequences: p.otherSequences?.map(({ timeline, ...info }) => ({
      ...info,
      timeline: { ...timeline, song: saveSong(timeline.song) },
    })),
  }
}
/** The bytes of media in a record. Linked files are not in it. */
const mediaIn = (value: Saved | BinaryDraft) => 'packed' in value ? value.packed.byteLength : [...new Set(filesOf(value))].reduce((sum, { size }) => sum + size, 0)
/** The files of the page of which each record has the copies, in the same order, by the revision of the record. A strong reference would keep the space of removed files. */
const sources = new Map<string, Map<number, WeakRef<File>[]>>()
const source = (id: string, revision: number, files: File[]) => sources.set(id, new Map(sources.get(id)).set(revision, files.map((file) => new WeakRef(file))))
async function writeProject(open: Project, revision: number, byCommand: boolean) {
  const p = outside(open), record = recordOf(open, revision)
  const base = await db()
  const store = (value: Saved | BinaryDraft, files: File[]) =>
    pace.save(mediaIn(value), () => new Promise<void>((ok, bad) => {
      const tx = base.transaction('projects', 'readwrite'), before = sources.get(p.id)
      // It can throw, and then there is no new record.
      tx.objectStore('projects').put(hide(value))
      source(p.id, revision, files)
      tx.oncomplete = () => {
        sources.set(p.id, new Map([[revision, sources.get(p.id)!.get(revision)!]]))
        ok()
      }
      tx.onabort = () => {
        sources.set(p.id, before ?? new Map())
        bad(tx.error)
      }
    }))
  const put = (value: Saved | BinaryDraft, files = filesOf(value)) => versions ? versions.save(value, byCommand, () => store(value, files)) : store(value, files)
  const hasAudioFiles = (timeline: TimelineData) => timeline.audio?.length || timeline.song?.file
  const hasFiles =
    p.clips.some((c) => c.file) ||
    hasAudioFiles(p) ||
    p.otherSequences?.some(({ timeline }) => hasAudioFiles(timeline))
  if (!hasFiles || p.clips.some((c) => c.linked)) return put(record)
  if (!binaryOnly) {
    try {
      return await put(record)
    } catch (e) {
      if (e instanceof DOMException && e.name === 'QuotaExceededError') throw e
    }
  }
  const files: File[] = [], packed = await (await packageProject(p, true, files)).arrayBuffer()
  const { id, name, updated, upgradedFrom } = record
  const message = await put({ id, name, updated, upgradedFrom, formatVersion, revision, packed }, files)
  binaryOnly = true
  return message
}
export async function projects() {
  await Promise.allSettled(saves.values())
  const base = await db()
  const drafts = await new Promise<DraftInfo[]>((ok, bad) => {
    const req = base.transaction('projects').objectStore('projects').openCursor()
    const items: DraftInfo[] = []
    req.onsuccess = () => {
      const c = req.result
      if (!c) return ok(items.sort((a, b) => b.updated - a.updated))
      const { id, name, updated, upgradedFrom, revision, formatVersion } = show<DraftInfo>(c.value)
      items.push({ id, name, updated, upgradedFrom, revision, formatVersion })
      c.continue()
    }
    req.onerror = () => bad(req.error)
  })
  const originals = new Set(drafts.map(({ upgradedFrom }) => upgradedFrom)), trash = await deletedAt()
  return drafts.map((draft) => ({ ...draft, original: originals.has(draft.id), deleted: isDeleted(draft, trash.get(draft.id)) }))
}
export type Draft = Awaited<ReturnType<typeof projects>>[number]
/** A save after the deletion can only come from another tab where the project is open. It counts again then, so that no work is lost. */
const isDeleted = ({ updated }: DraftInfo, at?: number) => at !== undefined && updated <= at

/** Stops saving a project here, and waits for a save that is already running. */
async function stopSaving(id: string) {
  gone.add(id)
  queued.delete(id)
  await saves.get(id)?.catch(() => {})
}
/** Moves a project to Recently deleted. Its record stays as it is. */
export async function deleteProject(id: string) {
  await stopSaving(id)
  try {
    await throwAway(id)
  } catch (error) {
    gone.delete(id)
    throw error
  }
}
export async function undelete(id: string) {
  await takeBack(id)
}
/** Removes deleted projects for good, unless another tab has saved them since. */
export async function removeForGood(ids: string[]) {
  const base = await db(), trash = await deletedAt()
  for (const id of ids) {
    await stopSaving(id)
    let removed = false
    await new Promise<void>((ok, bad) => {
      const tx = base.transaction('projects', 'readwrite'), store = tx.objectStore('projects'), request = store.get(id)
      request.onsuccess = () => {
        removed = !request.result || isDeleted(show(request.result), trash.get(id))
        if (removed) store.delete(id)
      }
      tx.oncomplete = () => ok()
      tx.onabort = () => bad(tx.error)
    })
    // What stays behind goes when MattCut starts.
    if (removed) await versions?.forget(id).catch(() => {})
    await takeBack(id)
  }
}
export async function removeExpired(remove = removeForGood) {
  const old = [...(await deletedAt())].filter(([, at]) => Date.now() - at > keptFor)
  await remove(old.map(([id]) => id))
}
/** Saves a copy without opening it. An old draft becomes an upgraded copy. The project `current` stays the last one saved, which opens next time. Only when it is an original of MattCut 1.2.0, which is never written, the copy opens next. Returns the copy. */
export async function duplicateProject(id: string, current: string) {
  await saves.get(id)
  const { project: p } = await restore(id), copy = { ...p, id: uid(), upgradedFrom: undefined, name: p.name + ' copy' }
  try {
    await saveProject(copy)
  } finally {
    freeFiles(p)
  }
  const base = await db(), deleted = (await deletedAt()).get(current)
  let before = 0, after = 0
  const last = await saved(current)
  await pace.save(last ? mediaIn(last) : 0, () => new Promise<void>((ok, bad) => {
    const tx = base.transaction('projects', 'readwrite'), store = tx.objectStore('projects'), request = store.get(current)
    request.onsuccess = () => {
      // One more, in case the copy was saved within the same millisecond.
      const last = request.result && show(request.result)
      if (!last?.formatVersion || isDeleted(last, deleted)) return
      const updated = Date.now() + 1
      store.put(hide({ ...last, updated }))
      before = last.updated
      after = updated
    }
    tx.oncomplete = () => ok()
    tx.onabort = () => bad(tx.error)
  }))
  versions?.touched(current, before, after)
  return { id: copy.id, name: copy.name }
}
/** Lets go of the addresses that opening made for its files. */
export function freeFiles({ clips }: Project) {
  for (const { url } of clips) if (url.startsWith('blob:')) URL.revokeObjectURL(url)
}
/** A project as it is stored, only to pack it. Nothing when it is deleted or gone. */
export async function storedProject(id: string) {
  const draft = (await projects()).find((one) => one.id === id)
  if (!draft || draft.deleted) return
  const { project } = await restore(id)
  freeFiles(project)
  return project
}
async function saved(id: string) {
  const base = await db()
  return new Promise<Saved | BinaryDraft | undefined>((ok, bad) => {
    const req = base.transaction('projects').objectStore('projects').get(id)
    req.onsuccess = () => ok(req.result && show(req.result))
    req.onerror = () => bad(req.error)
  })
}
const filesFrom = async (p: Saved | BinaryDraft) => 'packed' in p ? filesIn(new Blob([p.packed])) : filesOf(p)
/** The files of a saved project. Each is linked to the file of the page that was saved in its place. */
export async function storedFiles(id: string): Promise<File[]> {
  const p = await saved(id)
  if (!p) return []
  // Before anything else is awaited, because a save that ends forgets the record before it.
  const known = sources.get(id)?.get(p.revision ?? 0), files = await filesFrom(p)
  // One that the page let go of still says that the copy belongs to no other file.
  if (known?.length === files.length) files.forEach((copy, i) => link(copy, known[i].deref() ?? new Blob()))
  return files
}
/** The states from before changes by commands. The website has none. */
export const versions = isDesktop ? new Versions(saved) : undefined
/** Removes what is too old or not needed any more. Comes when MattCut starts, and leaves out a project that a page has open. */
export async function startVersions() {
  await versions?.start((id, work) => navigator.locks.request('mattcut-project:' + id, { ifAvailable: true }, (lock) => (lock ? work() : undefined)))
}
/** The project as a version has it, and the id of that version. */
export async function openVersion(id: string, wanted: string) {
  const { version, record } = await versions!.open(id, wanted)
  return { version, project: (await revive({ ...record, id } as Saved | BinaryDraft)).project }
}
/** A draft from before the update opens as an upgraded copy. Its own record is never written again. */
export async function restore(id: string): Promise<{ project: Project; revision: number }> {
  // What is opened is not deleted, or another tab brought it back.
  gone.delete(id)
  const p = await saved(id)
  if (!p) throw Error('That local project is unavailable.')
  versions?.remember(id, p.updated, filesOf(p))
  const opened = await revive(p)
  // Only now, because the files of a project from a newer version may not be readable.
  if (!sources.get(id)?.has(p.revision ?? 0)) source(id, p.revision ?? 0, await filesFrom(p))
  return opened
}
async function revive(p: Saved | BinaryDraft): Promise<{ project: Project; revision: number }> {
  const { id } = p
  if ((p.formatVersion ?? 0) > formatVersion) throw Error(newerVersion)
  const old = !p.formatVersion
  const origin = old ? { id: uid(), upgradedFrom: id } : { id, upgradedFrom: p.upgradedFrom }
  if ('packed' in p) {
    return { project: { ...(await unpackProject(new Blob([p.packed]))), ...origin }, revision: p.revision ?? 0 }
  }
  const buffers = new Map<File | undefined, Promise<AudioBuffer>>()
  async function restoreSong(song: SavedSong | null): Promise<Song | null> {
    if (!song) return null
    let buffer = buffers.get(song.file)
    if (!buffer) {
      buffer = decode(song.file)
      buffers.set(song.file, buffer)
    }
    return { ...song, buffer: await buffer }
  }
  const { updated, formatVersion: _version, revision = 0, ...record } = p
  const current = <T extends TimelineData>(timeline: T): T =>
    old ? (upgradeTimeline(timeline as OldTimeline) as T) : timeline
  const song = await restoreSong(record.song)
  const otherSequences =
    record.otherSequences &&
    (await Promise.all(
      record.otherSequences.map(async ({ timeline, ...info }) => ({
        ...info,
        timeline: current({ ...timeline, song: await restoreSong(timeline.song) }),
      })),
    ))
  const project = opened({
    ...current({ ...record, song }),
    ...origin,
    otherSequences,
    clips: await Promise.all(
      record.clips.map((c) =>
        c.linked ? restoreMedia(c) : c.file ? { ...c, url: URL.createObjectURL(c.file) } : c,
      ),
    ),
  })
  return { project, revision }
}
