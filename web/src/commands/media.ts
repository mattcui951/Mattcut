import type { TextCue } from '../titles'
import { readCaptions } from '../caption-files'
import { arrange, assertEditable, shortestShot } from '../editing'
import { importMedia, whyNot } from '../import-problems'
import { nearestCut } from '../items'
import { pipDefaults, type Segment } from '../model'
import { defaultsOf } from '../new-project'
import { loadSong, sampleFor, uid, type Media, type Project, type Song } from '../project'
import { removeItems } from '../selection'
import { currentSequence, usesClipInOtherSequence } from '../sequences'
import { keyOf } from '../shortcuts'
import { mainLocked, same } from '../tracks'
import { CommandError, rounded, type Command } from './command'

const lengthOf = (p: Project, { kind, duration }: Media) => (kind === 'image' ? (p.stillSeconds ?? duration) : duration)
/** Puts sources at the end of the main track. */
export function append(p: Project, clips: Media[]): Project {
  let t = p.segments.at(-1)?.end ?? 0
  const added = clips.map((clip) => {
    const shot = { id: uid(), clipId: clip.id, start: t, end: t + lengthOf(p, clip), locked: false, offset: 0 }
    t = shot.end
    return shot
  })
  return { ...p, segments: [...p.segments, ...added], duration: t }
}
export const ownName = 'My edit'
/** What a person can change in a project apart from its name, to compare. What is off, empty or a default counts as not there, and ids do not count. */
const content = (p: Project) => {
  const { name: _name, song: _song, upgradedFrom: _from, activeSequence, ...rest } = p, all = { ...rest, ...defaultsOf(p), timeline: currentSequence({ activeSequence }).name }
  return JSON.parse(JSON.stringify(all, (key, value) => (key === 'id' || value === false || (Array.isArray(value) && !value.length) ? undefined : value)))
}
/** Own footage takes the place of the sample as long as it is as MattCut made it. */
export function replacesSample(p: Project) {
  const sample = sampleFor(p)
  // Undo of the import brings the sample back with the name that the import gave it.
  return !!sample && [sample.name, ownName].includes(p.name) && same(content(sample), content(p), 0)
}

type Named = Pick<File, 'name' | 'type'>
export type Imported = { media: Media[]; song?: Song; cues: TextCue[]; problems: string[]; songs: number }
const isCaptions = ({ name }: Named) => /\.(srt|ass|lrc|txt|vtt)$/i.test(name)
export const isMusic = (file: Named) => !isCaptions(file) && (file.type.startsWith('audio/') || /\.(wav|mp3|m4a|aac|flac|ogg)$/i.test(file.name))

const importFiles: Command = {
  name: 'import',
  about: 'Adds videos, pictures, music and caption files to the project.',
  details: [
    'Videos and pictures go to Media and to the end of the main track. The first music file becomes the soundtrack, and captions go on the timeline.',
    'Captions are linked to the shots they start in while state shows text among the linked items: they move with their shot and are deleted with it, unless they are locked. So put the shots in order first.',
    'The soundtrack ends with the last item on the timeline, also when the music is longer.',
    'Own footage takes the place of the sample project as long as nobody has edited it.',
  ],
  guide: { fill: 'Bring in sources with import, which also puts them on the timeline. With --media-only videos and pictures go only into Media, and add places them.' },
  examples: ['mattcut import intro.mp4 photo.jpg --project current', 'mattcut import song.mp3 lyrics.lrc --project current'],
  changes: true,
  parameters: [
    { name: 'files', type: 'file', positional: true, needed: true, repeated: true, about: 'The files to add.' },
    { name: 'media-only', type: 'switch', about: 'Adds videos and pictures to Media and puts nothing on the timeline.' },
  ],
  valid({ files }) {
    if (files?.includes('-')) throw new CommandError(2, 'import takes files by path, not from standard input.')
  },
  async load({ files: given, mediaOnly }, { read, signal }): Promise<Imported> {
    const paths = (given as (File | string)[]).filter((one) => typeof one === 'string'), got = paths.length ? await read!(paths) : []
    // A file that is not there is known by its path.
    const all = (given as (File | string)[]).map((one): { path?: string; file: File | string } => (typeof one === 'string' ? { path: one, file: got.shift()! } : { file: one }))
    const named = all.map(({ path, file }): Named => (typeof file === 'string' ? { name: path!, type: '' } : file))
    if (read) {
      if (named.some(({ name }) => /\.mattcut$/i.test(name))) throw new CommandError(2, 'Use mattcut project load for a MattCut project file.')
      if (named.filter(isMusic).length > 1) throw new CommandError(2, 'Name one music file. A project has one soundtrack.')
    }
    if (mediaOnly && named.some((one) => isCaptions(one) || isMusic(one))) throw new CommandError(2, 'Only videos and pictures can be added with --media-only.')
    const files = all.flatMap(({ file }) => (typeof file === 'string' ? [] : file)), captions = files.filter(isCaptions), music = files.filter(isMusic)
    const media: Media[] = [], cues: TextCue[] = [], problems: string[] = [], bad = new Map<File, string>()
    const fail = (file: File, why: string) => {
      problems.push(why)
      bad.set(file, why)
    }
    for (const file of files.filter((one) => !captions.includes(one) && !music.includes(one))) {
      if (signal?.aborted) break
      const loaded = await importMedia(file)
      if (loaded.media) media.push(loaded.media)
      if (loaded.problem) loaded.media ? problems.push(loaded.problem) : fail(file, loaded.problem)
    }
    let song: Song | undefined
    if (music.length && !signal?.aborted) {
      try {
        song = await loadSong(music[0])
      } catch {
        fail(music[0], await whyNot(music[0], 'sound'))
      }
    }
    for (const file of captions) {
      try {
        cues.push(...(await readCaptions(file)))
      } catch {
        fail(file, `${file.name} is ${file.size ? 'damaged or incomplete' : 'empty'}.`)
      }
    }
    // By command all files come in, or none.
    const why = read ? all.flatMap(({ file }) => (typeof file === 'string' ? file : bad.get(file) ?? [])) : []
    if (why.length || signal?.aborted) {
      for (const { url } of media) URL.revokeObjectURL(url)
      signal?.throwIfAborted()
      throw new CommandError(5, why.join(' '), undefined, why)
    }
    return { media, song, cues, problems, songs: music.length }
  },
  apply(p, { mediaOnly }, { media, song: loaded, cues, problems, songs }: Imported) {
    if (!media.length && !loaded && !cues.length) {
      if (problems.length) throw new CommandError(5, problems.join(' '), undefined, problems)
      return { project: p }
    }
    if (mediaOnly) return { project: { ...p, clips: [...p.clips, ...media] }, ids: media.map(({ id }) => id), problems }
    const sample = media.length > 0 && replacesSample(p), locked = mainLocked(p)
    const song = loaded ?? (sample ? null : p.song)
    let project: Project = {
      ...p, song, clips: sample ? media : [...p.clips, ...media], texts: [...(p.texts ?? []), ...cues],
      beats: song ? (loaded ? loaded.analysis.beats : p.beats) : [],
      ...(loaded && { musicMix: undefined, emphasis: 'all' }), ...(sample && { name: ownName, segments: [], duration: 0 }),
    }
    const before = project.segments.length
    if (!locked) project = append(project, media)
    const beatKey = keyOf('beat')
    return {
      project, problems, time: media.length ? 0 : undefined, ids: [...project.segments.slice(before), ...cues].map(({ id }) => id),
      notes: [
        ...(songs > 1 ? ['Only the first song was used. Add more tracks from Audio.'] : []),
        ...(sample ? ['Sample footage replaced. Undo to restore.'] : []),
        ...(media.length && locked ? ['Video track locked. Footage added to Media.'] : []),
        ...(loaded ? [project.beats.length ? 'Choose Cut to beat to sync footage.' : 'No beats found.' + (beatKey ? ` Use ${beatKey} to mark beats.` : '')] : []),
      ],
    }
  },
}

/** The part of a source to show, and its length. */
function partOf(p: Project, clip: Media, from?: number, to?: number) {
  const wrong = (message: string) => new CommandError(2, message)
  if (clip.kind === 'image') {
    if (from !== undefined) throw wrong('A picture takes only --to, as its length.')
    if (to !== undefined && to < shortestShot) throw Error('Keep at least one frame.')
    return { offset: 0, length: to ?? lengthOf(p, clip) }
  }
  const offset = from ?? 0, end = to ?? clip.duration
  // Times that were read from the state are rounded.
  if (Math.max(offset, end) > clip.duration + 0.001) throw wrong(`${clip.name} is ${rounded(clip.duration)} s long.`)
  if (end <= offset) throw wrong('--to has to be after --from.')
  if (end - offset < shortestShot) throw Error('Keep at least one frame.')
  return { offset, length: Math.min(end, clip.duration) - offset }
}
const add: Command = {
  name: 'add',
  about: 'Puts a source from Media on the timeline.',
  details: [
    'Without --at it goes to the end of the main track. With --at and the main track magnet on, it goes in at the nearest cut and later shots move. With the magnet off it needs free room there.',
    'With --overlay it goes above the main track as a small picture, and ends with the project at the latest.',
  ],
  examples: ['mattcut add --project current --media a1b2c3d4 --from 2 --to 5.5', 'mattcut add --project current --media a1b2c3d4 --overlay --at 0:12'],
  changes: true,
  parameters: [
    { name: 'media', type: 'media', needed: true, about: 'The source.' },
    { name: 'overlay', type: 'switch', about: 'Puts it above the main track.' },
    { name: 'at', type: 'time', unit: 's', about: 'Where it starts on the timeline.', default: 'the end of the main track, or 0 for an overlay' },
    { name: 'from', type: 'time', unit: 's', about: 'Where to begin in a video.', default: '0' },
    { name: 'to', type: 'time', unit: 's', about: 'Where to end in a video, or how long a picture is shown.', default: 'the end of the video, or the still duration of the project' },
  ],
  apply(p, { media, overlay, at, from, to }) {
    const clip = p.clips.find(({ id }) => id === media)!, { offset, length } = partOf(p, clip, from, to)
    const shot: Segment = { id: uid(), clipId: clip.id, start: at ?? 0, end: (at ?? 0) + length, offset, locked: false }
    if (overlay) {
      if (shot.start < p.duration) shot.end = shot.start + Math.min(length, p.duration - shot.start)
      const short = to !== undefined && shot.end - shot.start < length - 0.001
      return {
        project: { ...p, overlays: [...(p.overlays ?? []), { ...shot, visual: { ...pipDefaults } }] }, ids: [shot.id], time: shot.start,
        notes: short ? [`The overlay ends with the project at ${rounded(shot.end)} s.`] : [],
      }
    }
    assertEditable(p)
    if (at === undefined) {
      const start = p.segments.at(-1)?.end ?? 0
      return { project: { ...p, segments: [...p.segments, { ...shot, start, end: start + length }] }, ids: [shot.id], time: start }
    }
    const cut = nearestCut(p.segments, at)
    const project = arrange(p, p.magnet ? p.segments.toSpliced(cut.index, 0, shot) : [...p.segments, shot])
    const start = p.magnet ? cut.time : at
    return { project, follow: { own: [shot.id] }, ids: [shot.id], time: start, notes: cutNote(p, at, start) }
  },
}
/** Says where a shot went when the magnet did not let it start at the time asked for. */
export const cutNote = (p: Project, asked: number, start: number, several = false) =>
  p.magnet && Math.abs(start - asked) > 0.0005
    ? [`The main track magnet is on, so the ${several ? 'shots went in at the nearest cut and the first starts' : 'shot went in at the nearest cut and starts'} at ${rounded(start)} s.`] : []

const removeMedia: Command = {
  name: 'media remove',
  about: 'Removes a source from Media, with all its shots on the open timeline.',
  details: ['A source that another timeline uses stays.'],
  examples: ['mattcut media remove --project current --media a1b2c3d4'],
  changes: true,
  parameters: [{ name: 'media', type: 'media', needed: true, about: 'The source.' }],
  apply(p, { media }) {
    if (usesClipInOtherSequence(p, media)) throw Error('This source is still in use on another timeline.')
    const used = [...p.segments, ...(p.overlays ?? [])].filter(({ clipId }) => clipId === media).map(({ id }) => id)
    return { project: { ...removeItems(p, used), clips: p.clips.filter(({ id }) => id !== media) }, follow: { own: used }, ids: used }
  },
}
export const mediaCommands = [importFiles, add, removeMedia]
