import { shownClips } from '../compounds'
import { drawPicture } from '../export-client'
import { exportDimensions, type Resolution } from '../model'
import { packageProject } from '../portable'
import type { Project } from '../project'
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
const saved = ({ path }: { path: string }) => `Saved ${path}`

export const projectSave: OutputCommand = {
  name: 'project save', about: 'Saves the project as a file.', examples: ['mattcut project save --project current --out trip.mattcut'], changes: false,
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
  name: 'frame', about: 'Saves a picture of the project at a time.', examples: ['mattcut frame --project current --at 3.5 --out look.png'], changes: false,
  guide: { look: 'Look at the edit with frame, which saves a picture of any moment.' },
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

/** Saving a project stands with the other commands for projects. */
export const outputCommands: OutputCommand[] = [frame]
export const outputNamed = (name: string) => [projectSave, ...outputCommands].find((one) => one.name === name)
