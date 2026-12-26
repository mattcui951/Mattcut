import { encodeWav, mixdown } from '../audio'
import { exportAlone } from '../command-exports'
import { shownClips } from '../compounds'
import { drawPicture } from '../export-client'
import { cleanExports, sizeText } from '../export-file'
import { encoders, exportDimensions, frameRate, videoBitrate, type EncoderChoice, type Resolution } from '../model'
import { packageProject } from '../portable'
import type { Project } from '../project'
import { dismissExport, exportVideo, type VideoFormat } from '../render'
import { encoderKey, storedChoice } from '../stored-choice'
import { CommandError, reasonOf, rounded, type Command, type Parameter, type Values } from './command'
import type { Port } from './port'
import { settings } from './project'

/** A command that writes a file from the saved project. It works in the hidden page and changes nothing. */
type OutputCommand = Command & {
  /** Gives what the command answers. The target was checked already, and `path` is its whole path. */
  write: (project: Project, values: Values, path: string, port: Port, note: (text: string) => void) => Promise<object>
  text: (answer: never) => string
}

const overwrite: Parameter = { name: 'overwrite', type: 'switch', about: 'Replaces a file that is there already.' }
const endingOf = (out: string) => /\.([^.\\/]+)$/.exec(out)?.[1].toLowerCase()
/** Refuses a file with another ending. */
function needsEnding(out: string | undefined, ...endings: string[]) {
  if (out === undefined || endings.includes(endingOf(out) ?? '')) return
  const names = endings.map((one) => '.' + one)
  throw new CommandError(2, `--out needs a file that ends in ${[names.slice(0, -1).join(', '), names.at(-1)].filter(Boolean).join(' or ')}.`)
}
const missingSources = (names: string[]) =>
  new CommandError(5, `These sources are missing: ${names.join(', ')}.`, 'Open the project in MattCut and relink them in Media.')
const details = [
  'The file gets its name only when it is complete. Until then its name is 22 characters longer, so a path close to 260 characters can fail on Windows.',
  'On a disk without hard links, such as exFAT, do not let another program write the same file at the same time. It could be replaced.',
]
const saved = ({ path }: { path: string }) => `Saved ${path}`

export const projectSave: OutputCommand = {
  name: 'project save', about: 'Saves the project as a file.', details, examples: ['mattcut project save --project current --out trip.mattcut'], changes: false,
  parameters: [{ name: 'out', type: 'text', needed: true, about: 'The .mattcut file to write.' }, overwrite],
  valid: ({ out }) => needsEnding(out, 'mattcut'),
  async write(project, values, path, port) {
    const missing = project.clips.filter(({ linked, file }) => linked && !file)
    if (missing.length) throw missingSources(missing.map(({ name }) => name))
    const blob = await packageProject(project).catch((error) => { throw new CommandError(5, reasonOf(error)) })
    port.signal.throwIfAborted()
    await port.save(blob, values.out, values.overwrite)
    return { path, bytes: blob.size }
  },
  text: saved,
}

const isEmpty = (p: Project) => p.duration <= 0 || !(p.segments.length || p.overlays?.length || p.texts?.length)
const empty = () => new CommandError(1, 'The project is empty.', 'Import a file first.')
/** Refuses a project of which something cannot be drawn. */
function needsSources(p: Project) {
  const shown = shownClips(p), missing = p.clips.filter(({ offline, id }) => offline && shown.has(id))
  if (missing.length) throw missingSources(missing.map(({ name }) => name))
}
const sizeOf = (p: Project): Resolution => p.resolution ?? 720
const resolution: Parameter = { ...settings.resolution, default: 'that of the project' }

const frame: OutputCommand = {
  name: 'frame', about: 'Saves a picture of the project at a time.',
  details: ['It shows the project as it will be exported, not a source. To look through a source, put it on the timeline first.', ...details], examples: ['mattcut frame --project current --at 3.5 --out look.png'], changes: false,
  guide: { look: 'look at the edit with frame, which saves a picture of any moment.' },
  parameters: [
    { name: 'at', type: 'time', unit: 's', needed: true, about: 'The time of the picture on the timeline.' },
    { name: 'out', type: 'text', needed: true, about: 'The .png or .jpg file to write.' }, resolution, overwrite,
  ],
  valid: ({ out }) => needsEnding(out, 'png', 'jpg'),
  async write(project, { at, out, overwrite, resolution = sizeOf(project) }, path, port) {
    if (isEmpty(project)) throw empty()
    if (at >= project.duration) throw new CommandError(1, `The project ends at ${rounded(project.duration)} s.`)
    needsSources(project)
    const blob = await drawPicture(project, resolution, at, endingOf(out) === 'png' ? 'image/png' : 'image/jpeg', port.signal).catch((error) => {
      port.signal.throwIfAborted()
      throw new CommandError(5, reasonOf(error))
    })
    await port.save(blob, out, overwrite)
    return { path, time: at, ...exportDimensions(project.ratio, resolution) }
  },
  text: saved,
}

const encoderWords: Record<string, EncoderChoice> = { automatic: 'no-preference', 'graphics-card': 'prefer-hardware', processor: 'prefer-software' }
type Made = { path: string; duration: number; width?: number; height?: number; fps?: number; bytes: number }
/** Says each ten percent once. */
function tenths(say: (text: string) => void) {
  let told = 0
  return (fraction: number) => {
    while (told < Math.floor(fraction * 10 + 1e-9)) say(`Export ${++told * 10} %`)
  }
}
let cleaned = false

const exportFile: OutputCommand = {
  name: 'export', about: 'Saves the project as a video or sound file.', details, changes: false,
  guide: { save: 'Save the finished video or sound with export.' },
  examples: [
    'mattcut export --project current --out trip.mp4', 'mattcut export --project current --out trip.mp4 --resolution 1080 --quality high',
    'mattcut export --project current --out trip.wav',
  ],
  parameters: [
    { name: 'out', type: 'text', needed: true, about: 'The .mp4, .mov, .webm or .wav file to write.' }, resolution,
    { name: 'quality', type: 'choice', choices: ['auto', 'small', 'high'], about: 'How MattCut balances file size and picture quality.', default: 'auto' },
    { name: 'bitrate', type: 'number', whole: true, min: 100, max: 100_000, unit: 'kbps', about: 'The bitrate of the picture in kbps.' },
    { name: 'encoder', type: 'choice', choices: Object.keys(encoderWords), about: 'What encodes the picture.', default: 'the one chosen in Export' }, overwrite,
  ],
  valid({ out, ...values }) {
    needsEnding(out, 'mp4', 'mov', 'webm', 'wav')
    const video = ['resolution', 'quality', 'bitrate', 'encoder'].find((name) => values[name] !== undefined)
    if (out !== undefined && endingOf(out) === 'wav' && video) throw new CommandError(2, `A sound file takes no --${video}.`)
    if (values.quality !== undefined && values.bitrate !== undefined) throw new CommandError(2, 'Use --quality or --bitrate, not both.')
  },
  async write(project, { out, overwrite, resolution = sizeOf(project), quality = 'auto', bitrate, encoder }, path, port, note) {
    const format = endingOf(out) as VideoFormat | 'wav', { signal } = port, wav = format === 'wav'
    if (wav ? project.duration <= 0 : isEmpty(project)) throw empty()
    if (!wav) needsSources(project)
    const duration = rounded(project.duration)
    return exportAlone(async (): Promise<Made> => {
      signal.throwIfAborted()
      // A page that was killed can have left a file. Those that somebody still uses stay.
      if (!cleaned) void cleanExports()
      cleaned = true
      let blob: Blob | undefined
      const lost: string[] = [], tell = (text: string) => {
        lost.push(text)
        note(text)
      }
      try {
        const audio = await mixdown(project, tell)
        signal.throwIfAborted()
        if (wav) {
          const shown = shownClips(project)
          for (const { id, kind, name, file, offline } of project.clips) if (offline && !file && kind === 'video' && shown.has(id)) tell(`Could not read audio from ${name}.`)
          if (!audio) throw new CommandError(1, 'No audible tracks to export.', undefined, undefined, lost.join(' ') || undefined)
          blob = new Blob([encodeWav(audio)], { type: 'audio/wav' })
        } else {
          blob = await exportVideo(project, audio, resolution, tenths(port.progress), signal, {
            format, bitrate: bitrate === undefined ? videoBitrate(quality, resolution) : bitrate * 1000,
            encoder: encoder ? encoderWords[encoder] : storedChoice(encoderKey, encoders, 'no-preference'),
          })
        }
        signal.throwIfAborted()
        await port.save(blob, out, overwrite)
        const { size: bytes } = blob
        return wav ? { path, duration, bytes } : { path, duration, ...exportDimensions(project.ratio, resolution), fps: frameRate(project), bytes }
      } catch (error) {
        signal.throwIfAborted()
        if (error instanceof CommandError) throw error
        const cause = error instanceof Error && typeof error.cause === 'string' ? error.cause : undefined
        throw new CommandError(5, reasonOf(error), undefined, undefined, cause)
      } finally {
        if (blob) await dismissExport(blob)
      }
    }, signal)
  },
  text: ({ path, duration, width, height, fps, bytes }: Made) =>
    `${saved({ path })}\n${[`${duration} s`, ...(width ? [`${width} x ${height}`, `${fps} fps`] : []), sizeText(bytes)].join(', ')}`,
}

/** Saving a project stands with the other commands for projects. */
export const outputCommands: OutputCommand[] = [frame, exportFile]
export const outputNamed = (name: string) => [projectSave, ...outputCommands].find((one) => one.name === name)
