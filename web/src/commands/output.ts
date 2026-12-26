import { packageProject } from '../portable'
import type { Project } from '../project'
import { CommandError, reasonOf, type Command, type Parameter, type Values } from './command'
import type { Port } from './port'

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

const outputs: OutputCommand[] = [projectSave]
export const outputNamed = (name: string) => outputs.find((one) => one.name === name)
