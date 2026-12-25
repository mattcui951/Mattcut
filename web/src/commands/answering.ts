import type { Result, Session } from '../session'
import { answer, failure, parse, type Line } from './cli'
import { CommandError, type Values } from './command'

/** What the program prints on standard output and standard error, and the code it ends with. */
export type Answer = { code: number; output: string; error: string; quit?: true }

export const busy = () => new CommandError(4, 'MattCut is busy in the window. Try again in a moment.')
export const reasonOf = (error: unknown) => (error instanceof Error ? error.message : String(error))
export const done = ({ project: { id, name }, ...result }: Pick<Result, 'command' | 'project' | 'revision'> & Partial<Result>, { json }: Line): Answer =>
  ({ code: 0, output: answer({ changed: true, ids: [], notes: [], problems: [], removed: 0, project: { id, name }, ...result }, json), error: '' })

/** Reads the words and carries them out. Every error becomes an answer, so that a wrong command never ends another one. */
export async function answered<T>(words: string[], work: (line: Line) => Promise<T> | T): Promise<T | Answer> {
  const end = words.indexOf('--'), json = words.slice(0, end < 0 ? undefined : end).includes('--json')
  let command: string | undefined
  try {
    const line = parse(words)
    command = line.command
    return await work(line)
  } catch (error) {
    const { code, text } = failure(command, error, false)
    return { code, output: json ? failure(command, error, true).text : '', error: text }
  }
}

/** Standard input as the client sent it. */
const inputFile = (input: string) => new File([Uint8Array.from(atob(input), (letter) => letter.charCodeAt(0))], 'steps.json')
/** Refuses what needs files from paths. */
export async function refuseFiles({ command, values, files }: Line, input = '') {
  const later = () => new CommandError(6, 'This command is not ready yet.')
  if (command === 'project save') throw later()
  const paths = files.flatMap((name) => values[name])
  if (paths.some((path) => path !== '-')) throw later()
  if (command !== 'run') return
  let steps: unknown
  try {
    steps = JSON.parse(await inputFile(input).text())
  } catch {
    // The command itself says what is wrong.
  }
  if (Array.isArray(steps) && steps.some((step?: Values) => step?.command === 'import')) throw later()
}

/** Waits for the save of a change. The change stays, also when it could not be saved. */
export async function save(session: Session) {
  try {
    await session.saved()
  } catch (error) {
    throw new CommandError(5, 'The change was made, but it could not be saved. ' + reasonOf(error))
  }
}
/** Waits until a new project is stored. */
export async function made<T>(store: () => Promise<T>): Promise<T> {
  try {
    return await store()
  } catch (error) {
    throw notMade(reasonOf(error))
  }
}
export const notMade = (reason: string) => new CommandError(5, 'The project was not made. ' + reason)
/** Carries out a command on the open project. */
export function runIn(session: Session, { command, values, files, ifRevision }: Line, input = '', rest?: () => Promise<void>): Promise<Result> {
  const given = files.length ? { ...values, ...Object.fromEntries(files.map((name) => [name, inputFile(input)])) } : values
  return session.run(command, given, 'command', undefined, { rest, expected: ifRevision })
}
