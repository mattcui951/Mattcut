import type { AudioItem, Mix } from './audio'
import { colorFilterIds } from './color'
import {
  blank,
  loadMedia,
  loadSong,
  type Project,
  type Media,
  type Sequence,
  type Song,
  type TimelineData,
} from './project'
import { compoundClip, nesting, nestingLimit, opened, shotsOf, timelines } from './compounds'
import { timed } from './editing'
import {
  transitions,
  visualChannels,
  blendModes,
  canvasPatterns,
  canvasImageLimit,
  resolutions,
  trackKinds,
  type TrackKind,
} from './model'
import { currentSequence, sequenceNameLimit, timelineData, withSequenceTime } from './sequences'
import { titleAlignments, titleFonts, titlePositions } from './titles'
import { tolerance, upgradeTimeline } from './tracks'

const magic = 'MattCut1'
// Files without a number are version 1. Version 3 has tracks.
export const formatVersion = 3
export const newerVersion =
  'This project was saved by a newer version of MattCut. Update MattCut to open it.'
/** The most bytes of JSON before the files. */
export const headLimit = 16777216
const encoder = new TextEncoder(),
  decoder = new TextDecoder()
type Entry = { name: string; size: number; type: string; lastModified?: number }
type PackedTrack = Omit<AudioItem, 'file'> & { index: number }
type PackedTimeline = {
  scene: Omit<TimelineData, 'song' | 'audio'>
  song: number | null
  audio: PackedTrack[]
}
type PackedSequence = Omit<Sequence, 'timeline'> & PackedTimeline
type Data = {
  formatVersion?: number
  files: Entry[]
  clips: {
    id: string
    name: string
    /** A compound clip has a timeline instead of a file. */
    kind?: 'compound'
    sequence?: string
    index?: number
    poster?: number
    duration?: number
    width?: number
    height?: number
  }[]
  song: number | null
  audio: PackedTrack[]
  scene: PackedTimeline['scene'] & { name: string }
  activeSequence?: Project['activeSequence']
  sequences?: PackedSequence[]
}
function check(ok: unknown): asserts ok {
  if (!ok) throw Error('This MattCut file is incomplete or has an unsupported format.')
}
const object = (value: unknown) => typeof value === 'object' && value !== null && !Array.isArray(value)
const validSpeed = (value?: number) =>
  value === undefined || (Number.isFinite(value) && value >= 0.1 && value <= 16)
const validOffset = (value: number) => Number.isFinite(value) && value >= 0

function validateMix(mix?: Mix) {
  if (mix === undefined) return
  check(object(mix) && [mix.volume, mix.fadeIn, mix.fadeOut].every((v) => v === undefined || validOffset(v)))
  check(mix.mute === undefined || typeof mix.mute === 'boolean')
}

function validateTracks({ scene, audio }: Pick<PackedTimeline, 'scene' | 'audio'>) {
  const { tracks, magnet, follow } = scene
  const flags = (...values: unknown[]) =>
    values.every((value) => value === undefined || typeof value === 'boolean')
  check(typeof magnet === 'boolean')
  check(
    object(follow) && [follow.text, follow.audio, follow.overlay].every((value) => typeof value === 'boolean'),
  )
  check(Array.isArray(tracks))
  const kinds = new Map<string, TrackKind>()
  for (const track of tracks) {
    check(object(track) && typeof track.id === 'string' && track.id.length > 0 && !kinds.has(track.id))
    check(trackKinds.includes(track.kind) && (track.kind === 'main') === (track.id === 'main'))
    check(flags(track.hidden, track.muted, track.locked))
    kinds.set(track.id, track.kind)
  }
  check(kinds.has('main'))
  const items = [
    ...(scene.overlays ?? []).map((item) => ({ item, kind: 'overlay' })),
    ...(scene.texts ?? []).map((item) => ({ item, kind: item.kind })),
    ...audio.map((item) => ({ item, kind: 'audio' })),
  ].sort((a, b) => a.item.start - b.item.start)
  const ends = new Map<string, number>()
  for (const { item, kind } of items) {
    const track = item.track ?? ''
    check(kinds.get(track) === kind && item.start >= (ends.get(track) ?? 0) - tolerance)
    ends.set(track, item.end)
  }
  for (const item of [...scene.segments, ...items.map(({ item }) => item)]) {
    check(flags(item.disabled, item.locked))
    check(item.group === undefined || (typeof item.group === 'string' && item.group.length > 0))
  }
  check(scene.segments.every((shot) => shot.track === undefined))
}

function validateTimeline({ scene, audio }: PackedTimeline, clips: Set<string>, version: number) {
  check(
    object(scene) &&
      ['16:9', '9:16', '1:1'].includes(scene.ratio) &&
      (scene.resolution === undefined || resolutions.includes(scene.resolution)) &&
      [24, 25, 30, 60].includes(scene.fps === undefined ? 30 : scene.fps) &&
      transitions.includes(scene.transition) &&
      typeof scene.zoom === 'boolean' &&
      ['all', 'strong', 'bass', 'sections'].includes(scene.emphasis) &&
      (scene.background === undefined || typeof scene.background === 'string'),
  )
  check(
    object(scene.options) &&
      [1, 2, 4, 8].includes(scene.options.every) &&
      typeof scene.options.strongOnly === 'boolean' &&
      Number.isFinite(scene.options.seed) &&
      Number.isFinite(scene.options.minDuration) &&
      Number.isFinite(scene.options.maxDuration) &&
      scene.options.minDuration >= 0.04 &&
      scene.options.maxDuration <= 3600 &&
      scene.options.maxDuration >= scene.options.minDuration,
  )
  check(
    Array.isArray(scene.segments) &&
      (scene.overlays === undefined || Array.isArray(scene.overlays)) &&
      (scene.texts === undefined || Array.isArray(scene.texts)) &&
      Array.isArray(audio) &&
      Array.isArray(scene.beats) &&
      scene.beats.every((beat) => object(beat) && validOffset(beat.time) && Number.isFinite(beat.strength)),
  )
  check(scene.markers === undefined || (Array.isArray(scene.markers) && scene.markers.every(validOffset)))
  check(
    scene.markerDetails === undefined ||
      (Array.isArray(scene.markerDetails) &&
        scene.markerDetails.every(
          (m) =>
            object(m) &&
            validOffset(m.time) &&
            typeof m.name === 'string' &&
            m.name.length <= 80 &&
            typeof m.color === 'string' &&
            /^#[0-9a-f]{6}$/i.test(m.color),
        )),
  )
  check(
    scene.frameStep === undefined ||
      (Number.isInteger(scene.frameStep) && scene.frameStep >= 1 && scene.frameStep <= 120),
  )
  check(
    scene.stillSeconds === undefined ||
      (Number.isFinite(scene.stillSeconds) && scene.stillSeconds >= 0.1 && scene.stillSeconds <= 600),
  )
  if (scene.guides !== undefined) {
    check(Array.isArray(scene.guides) && scene.guides.length <= 50 && new Set(scene.guides.map((one) => one?.id)).size === scene.guides.length)
    for (const one of scene.guides)
      check(object(one) && typeof one.id === 'string' && one.id && ['x', 'y'].includes(one.axis) && validOffset(one.at) && one.at <= 1)
  }
  const fill = scene.canvasFill
  if (fill !== undefined) {
    check(
      object(fill) &&
        ((fill.mode === 'blur' &&
          Number.isInteger(fill.strength) &&
          fill.strength >= 1 &&
          fill.strength <= 100) ||
          (fill.mode === 'pattern' && canvasPatterns.includes(fill.pattern)) ||
          (fill.mode === 'image' &&
            (fill.name === undefined || (typeof fill.name === 'string' && fill.name.length <= 255)) &&
            (fill.src === undefined ||
              (typeof fill.src === 'string' &&
                fill.src.length <= canvasImageLimit &&
                /^data:image\/(?:jpeg|png);base64,[\w+/]+={0,2}$/.test(fill.src))))),
    )
  }
  validateMix(scene.musicMix)
  const items = new Set<string>()
  for (const item of [...scene.segments, ...(scene.overlays ?? []), ...(scene.texts ?? []), ...audio]) {
    check(
      object(item) &&
        typeof item.id === 'string' &&
        item.id.length > 0 &&
        !items.has(item.id) &&
        validOffset(item.start) &&
        Number.isFinite(item.end) &&
        item.end > item.start &&
        item.end <= 86400,
    )
    items.add(item.id)
  }
  for (const cue of scene.texts ?? []) {
    check(
      typeof cue.text === 'string' &&
        ['title', 'caption'].includes(cue.kind) &&
        (cue.speaker === undefined ||
          (typeof cue.speaker === 'string' && cue.speaker.length <= 64 && !/[\r\n]/.test(cue.speaker))) &&
        (cue.hideSpeaker === undefined || typeof cue.hideSpeaker === 'boolean') &&
        (cue.language === undefined || typeof cue.language === 'string') &&
        (cue.translation === undefined ||
          (object(cue.translation) &&
            typeof cue.translation.text === 'string' &&
            typeof cue.translation.source === 'string' &&
            typeof cue.translation.language === 'string' &&
            ['original', 'translated', 'both'].includes(cue.translation.view))) &&
        (cue.size === undefined || (Number.isFinite(cue.size) && cue.size > 0)) &&
        (cue.color === undefined || typeof cue.color === 'string') &&
        (cue.backplate === undefined || typeof cue.backplate === 'boolean') &&
        (cue.effect === undefined || ['plain', 'outline', 'shadow', 'glow'].includes(cue.effect)) &&
        [cue.outlineEnabled, cue.shadowEnabled].every((value) => value === undefined || typeof value === 'boolean') &&
        [cue.outlineColor, cue.shadowColor].every(
          (value) => value === undefined || (typeof value === 'string' && /^#[\da-f]{6}$/i.test(value)),
        ) &&
        ([
          [cue.outlineWidth, 0, 30],
          [cue.shadowOpacity, 0, 100],
          [cue.shadowBlur, 0, 100],
          [cue.shadowDistance, 0, 100],
          [cue.shadowAngle, -180, 180],
          [cue.letterSpacing, -10, 50],
          [cue.lineSpacing, -30, 150],
        ] as const).every(([value, min, max]) =>
          value === undefined || (Number.isFinite(value) && value >= min && value <= max),
        ) &&
        [cue.shiftX, cue.shiftY, cue.rotation, cue.opacity].every(
          (v) => v === undefined || Number.isFinite(v),
        ) &&
        (cue.font === undefined || titleFonts.includes(cue.font)) &&
        (cue.position === undefined || titlePositions.includes(cue.position)) &&
        (cue.align === undefined || titleAlignments.includes(cue.align)),
    )
  }
  for (const shot of [...scene.segments, ...(scene.overlays ?? [])]) {
    check(
      clips.has(shot.clipId) &&
        validOffset(shot.offset) &&
        validSpeed(shot.speed) &&
        typeof shot.locked === 'boolean' &&
        (shot.transition === undefined || transitions.includes(shot.transition)) &&
        (shot.transitionDuration === undefined || validOffset(shot.transitionDuration)),
    )
    if (shot.visual !== undefined) {
      check(object(shot.visual))
      const { fit, filter, filterStrength, mirrorX, mirrorY, linkScale, blendMode, ...numbers } = shot.visual
      check(
        (blendMode === undefined || blendModes.includes(blendMode)) &&
          (fit === undefined || ['fill', 'fit'].includes(fit)) &&
          (filter === undefined || colorFilterIds.includes(filter)) &&
          (filterStrength === undefined || (Number.isFinite(filterStrength) && filterStrength >= 0 && filterStrength <= 1)) &&
          [mirrorX, mirrorY, linkScale].every((value) => value === undefined || typeof value === 'boolean') &&
          Object.values(numbers).every(Number.isFinite),
      )
    }
    if (shot.visualKeyframes !== undefined) {
      check(Array.isArray(shot.visualKeyframes))
      let previous = -1
      for (const key of shot.visualKeyframes) {
        check(
          object(key) &&
            validOffset(key.time) &&
            key.time > previous &&
            key.time <= shot.end - shot.start + 1e-6 &&
            visualChannels.some((channel) => Number.isFinite(key[channel])) &&
            visualChannels.every((channel) => key[channel] === undefined || Number.isFinite(key[channel])),
        )
        previous = key.time
      }
    }
    validateMix(shot.mix)
  }
  for (const track of audio) {
    check(
      typeof track.name === 'string' &&
        validOffset(track.offset) &&
        validSpeed(track.speed) &&
        (track.sourceDuration === undefined || validOffset(track.sourceDuration)) &&
        (track.loopDuration === undefined || validOffset(track.loopDuration)),
    )
    validateMix(track.mix)
  }
  if (version > 2) validateTracks({ scene, audio })
  else {
    const { trackLocked } = scene as { trackLocked?: unknown }
    check(trackLocked === undefined || typeof trackLocked === 'boolean')
  }
  const gaps = version > 2 && !scene.magnet
  let end = 0
  for (const shot of scene.segments) {
    check(gaps ? shot.start >= end - tolerance : Math.abs(shot.start - end) < tolerance)
    end = shot.end
  }
}
/** Compound clips: every one has a timeline of its own, none contains itself, and angles are tracks of multicamera timelines. */
function validateCompounds(data: Data, version: number) {
  const compounds = data.clips.filter(({ kind }) => kind !== undefined)
  const list = [{ id: 'main', ...data.activeSequence, scene: data.scene }, ...(data.sequences ?? [])]
  check(compounds.every(({ kind }) => version > 2 && kind === 'compound'))
  check(list.some(({ compound }) => !compound))
  for (const { compound, multicam, scene } of list) {
    check(compound === undefined || (version > 2 && compound === true))
    check(multicam === undefined || (compound && object(multicam) && scene.tracks.some(({ id }) => id === multicam.sound)))
  }
  const byId = new Map(list.filter(({ compound }) => compound).map((one) => [one.id, one]))
  const inside = new Map(compounds.map(({ id, sequence }) => [id, byId.get(sequence ?? '')]))
  check([...inside.values()].every(Boolean) && new Set(inside.values()).size === inside.size)
  for (const { angle, clipId } of list.flatMap(({ scene }) => shotsOf(scene))) {
    const cameras = inside.get(clipId)
    check(angle === undefined || (cameras?.multicam && cameras.scene.tracks.some(({ id, kind }) => id === angle && kind === 'overlay')))
  }
  check(nesting(list.map((one) => ({ ...one, timeline: one.scene })), compounds) <= nestingLimit)
}
export function downloadBlob(blob: Blob, name: string) {
  const href = URL.createObjectURL(blob),
    a = document.createElement('a')
  a.href = href
  a.download = name
  a.click()
  setTimeout(() => URL.revokeObjectURL(href), 60000)
}
// A length-delimited manifest and uncompressed file slices avoid base64 and copying large video buffers.
/** `dated` notes the times of the files, by which a saved project knows them again. `files` gets them in the order of the package. */
export async function packageProject(project: Project, dated = false, files: File[] = []): Promise<Blob> {
  const p = opened(project)
  const { clips } = p
  if (clips.some((c) => c.linked && !c.file))
    throw Error('Reconnect missing files before saving a portable project.')
  const indices = new Map<File, number>()
  const index = (file: File) => {
    const known = indices.get(file)
    if (known !== undefined) return known
    const i = files.push(file) - 1
    indices.set(file, i)
    return i
  }
  const samples = new Map<string, File>()
  async function bundled(path: string, name: string) {
    if (path.startsWith('data:image/jpeg;base64,')) {
      const bytes = Uint8Array.from(atob(path.split(',')[1]), (c) => c.charCodeAt(0))
      return new File([bytes], name, { type: 'image/jpeg' })
    }
    check(/^\/mattcut\/demo\/(?:[1-4]\.(?:mp4|jpg)|beat\.wav)$/.test(path))
    const cached = samples.get(path)
    if (cached) return cached
    const res = await fetch(path)
    if (!res.ok) throw Error('Sample is unavailable. Reconnect to include the sample files.')
    const blob = await res.blob()
    const file = new File([blob], name, { type: blob.type })
    samples.set(path, file)
    return file
  }
  async function packTimeline(timeline: TimelineData): Promise<PackedTimeline> {
    const { song, audio, ...scene } = timelineData(timeline)
    const soundtrack = song ? index(song.file ?? (await bundled('/mattcut/demo/beat.wav', song.name))) : null
    const tracks = (audio ?? []).map(({ file, ...item }) => ({ ...item, index: index(file) }))
    return { scene, song: soundtrack, audio: tracks }
  }
  const items: Data['clips'] = []
  for (const c of clips)
    if (c.kind === 'compound') items.push({ id: c.id, name: c.name, kind: c.kind, sequence: c.sequence, duration: c.duration, width: c.width, height: c.height })
    else items.push({
      id: c.id,
      name: c.name,
      index: index(c.file ?? (await bundled(c.url, c.name))),
      poster: c.kind === 'video' ? index(await bundled(c.thumb, 'preview.jpg')) : undefined,
      duration: c.duration,
      width: c.width,
      height: c.height,
    })
  const active = await packTimeline(p)
  const sequences: PackedSequence[] = []
  for (const { timeline, ...info } of p.otherSequences ?? [])
    sequences.push({ ...info, ...(await packTimeline(timeline)) })
  const manifest: Data = {
    formatVersion,
    ...active,
    scene: { ...active.scene, name: p.name },
    clips: items,
    // A file with other timelines says which one is open, or it cannot be opened.
    activeSequence: p.activeSequence || sequences.length ? { ...currentSequence(p), path: undefined } : undefined,
    sequences: sequences.length ? sequences : undefined,
    files: files.map(({ name, type, size, lastModified }) => ({ name, type, size, ...(dated && { lastModified }) })),
  }
  const bytes = encoder.encode(JSON.stringify(manifest))
  if (bytes.length > headLimit)
    throw Error('Project metadata exceeds 16 MB. Shorten the timeline before packaging.')
  const size = new DataView(new ArrayBuffer(4))
  size.setUint32(0, bytes.length)
  return new Blob([magic, size, bytes, ...files], { type: 'application/octet-stream' })
}
async function readHead(file: Blob) {
  const head = await file.slice(0, 12).arrayBuffer()
  check(head.byteLength === 12 && decoder.decode(head.slice(0, 8)) === magic)
  const len = new DataView(head).getUint32(8)
  check(len <= headLimit && file.size >= len + 12)
  let data: Data
  try {
    data = JSON.parse(await file.slice(12, len + 12).text())
  } catch {
    check(false)
  }
  check(object(data))
  const version = data.formatVersion === undefined ? 1 : data.formatVersion
  check(Number.isInteger(version) && version > 0)
  if (version > formatVersion)
    throw Error(newerVersion)
  let cursor = 12 + len
  check(
    Array.isArray(data.files) &&
      data.files.length <= 10000 &&
      Array.isArray(data.clips) &&
      (data.sequences === undefined || Array.isArray(data.sequences)),
  )
  const files = data.files.map((entry) => {
    check(object(entry))
    const { size, name, type, lastModified } = entry
    check(
      Number.isSafeInteger(size) &&
        size > 0 &&
        size <= file.size - cursor &&
        typeof name === 'string' &&
        typeof type === 'string',
    )
    const blob = file.slice(cursor, cursor + size)
    cursor += size
    return new File([blob], name, { type, lastModified })
  })
  check(cursor === file.size)
  return { data, version, files }
}
/** The files in a package, without reading them. */
export const filesIn = async (file: Blob) => (await readHead(file)).files
export async function unpackProject(file: Blob): Promise<Project> {
  const { data, version, files } = await readHead(file)
  const source = (index?: number) => {
    check(index !== undefined && Number.isInteger(index) && index >= 0 && index < files.length)
    return files[index]
  }
  check(object(data.scene) && typeof data.scene.name === 'string')
  const ids = new Set<string>()
  for (const c of data.clips) {
    check(
      object(c) && typeof c.id === 'string' && !!c.id.length && typeof c.name === 'string' && !ids.has(c.id),
    )
    ids.add(c.id)
    if (c.kind === undefined) source(c.index)
    if (c.poster !== undefined) source(c.poster)
  }
  const inactive = data.sequences ?? []
  const sequenceIds = new Set<string>()
  // Older versions left out the open timeline of a project that never had another one, only compounds.
  if (data.activeSequence === undefined && inactive.length && inactive.every((one) => object(one) && one.compound))
    data.activeSequence = currentSequence(data)
  if (data.activeSequence !== undefined || inactive.length) {
    check(object(data.activeSequence) && data.activeSequence)
    check(
      Number.isInteger(data.activeSequence.index) &&
        data.activeSequence.index >= 0 &&
        data.activeSequence.index <= inactive.length,
    )
    for (const sequence of [data.activeSequence, ...inactive]) {
      check(
        object(sequence) &&
          typeof sequence.id === 'string' &&
          !!sequence.id.length &&
          !sequenceIds.has(sequence.id) &&
          typeof sequence.name === 'string' &&
          !!sequence.name.trim().length &&
          sequence.name.length <= sequenceNameLimit &&
          validOffset(sequence.playhead),
      )
      sequenceIds.add(sequence.id)
    }
  }
  for (const sequence of [data, ...inactive]) {
    validateTimeline(sequence, ids, version)
    if (sequence.song !== null) source(sequence.song)
    for (const track of sequence.audio) source(track.index)
  }
  validateCompounds(data, version)
  if (
    [data, ...inactive].some((sequence) => sequence.song !== null) &&
    typeof OfflineAudioContext === 'undefined'
  )
    throw Error('Audio is unavailable. Open this project in Chrome on your Mac or PC.')
  const songs = new Map<number, Promise<Song>>()
  const base = { ...blank(), name: data.scene.name }
  async function unpackTimeline({ scene, song, audio }: PackedTimeline) {
    let soundtrack = song === null ? undefined : songs.get(song)
    if (song !== null && !soundtrack) {
      soundtrack = loadSong(source(song))
      songs.set(song, soundtrack)
    }
    const tracks = audio.map(({ index, ...track }) => ({ ...track, file: source(index) }))
    const timeline = timed({ ...base, ...scene, song: soundtrack ? await soundtrack : null, audio: tracks })
    return timelineData(version > 2 ? timeline : upgradeTimeline(timeline))
  }
  const clips: Media[] = []
  try {
    for (const c of data.clips.filter(({ kind }) => !kind)) {
      const original = source(c.index)
      let media: Media
      try {
        media = await loadMedia(original)
      } catch (error) {
        if (
          c.poster === undefined ||
          !c.duration ||
          c.duration <= 0 ||
          !c.width ||
          c.width <= 0 ||
          !c.height ||
          c.height <= 0 ||
          !Number.isFinite(c.duration + c.width + c.height)
        )
          throw error
        const poster = await loadMedia(source(c.poster))
        URL.revokeObjectURL(poster.url)
        check(poster.kind === 'image')
        media = {
          ...poster,
          file: original,
          kind: 'video',
          duration: c.duration,
          width: c.width,
          height: c.height,
          offline: true,
          url: URL.createObjectURL(original),
        }
      }
      clips.push({ ...media, id: c.id, name: c.name })
    }
    const otherSequences: Sequence[] = []
    for (const sequence of inactive) {
      const { id, name, playhead, compound, multicam } = sequence
      const timeline = await unpackTimeline(sequence)
      otherSequences.push({ id, name, playhead: Math.min(playhead, timeline.duration), ...(compound && { compound }), ...(multicam && { multicam }), timeline })
    }
    const project = { ...base, ...(await unpackTimeline(data)), clips, otherSequences }
    if (!data.activeSequence) return project
    const { id, name, playhead, index, compound, multicam } = data.activeSequence
    const active = withSequenceTime({ ...project, activeSequence: { id, name, playhead: 0, index, compound, multicam } }, playhead)
    const inside = new Map(timelines(active).map((one) => [one.id, one]))
    const all = data.clips.map((c) => {
      const media = clips.find((clip) => clip.id === c.id)
      if (media) return media
      const compound = compoundClip(c.id, inside.get(c.sequence!)!)
      check(Number.isFinite(c.duration) && Math.abs(compound.duration - c.duration!) <= tolerance)
      return compound
    })
    return opened({ ...active, clips: all })
  } catch (e) {
    clips.forEach((c) => URL.revokeObjectURL(c.url))
    throw e
  }
}
