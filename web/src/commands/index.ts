import { followMain } from '../editing'
import type { Project } from '../project'
import { allItems } from '../selection'
import { advance } from '../session'
import { CommandError, keyFor, nearest, resolve, rounded, type Command, type Moved, type Outcome, type Reading, type Values } from './command'
import { itemCommands } from './items'
import { mediaCommands } from './media'
import { projectCommands } from './project'
import { run } from './run'
import { state } from './state'

export const commands: Command[] = [state, ...mediaCommands, ...itemCommands, run, ...projectCommands]

export function find(name: string): Command {
  const command = commands.find((one) => one.name === name)
  if (command) return command
  const near = nearest(name, commands.map((one) => one.name))
  throw new CommandError(2, `There is no command "${name}".`, near ? `Did you mean "${near}"?` : 'See mattcut help.')
}

/** Reads the files of a command. */
export function load(command: Command, values: Values, reading: Reading = {}): Promise<unknown> | undefined {
  for (const value of command.parameters.filter(({ type }) => type === 'file').flatMap(({ name }) => values[keyFor(name)]))
    if (typeof value === 'string' && !reading.read) throw new CommandError(5, `${value} was not read.`)
  return command.load?.(values, reading)
}
/** The one file of a command. */
export async function fileOf(value: File | string, { read }: Reading): Promise<File> {
  const file = typeof value === 'string' ? (await read!([value]))[0] : value
  if (typeof file === 'string') throw new CommandError(5, file)
  return file
}

/** Those of the `linked` items that start at another time than before, except for the results of the command. */
export function movedItems(previous: Project, next: Project, linked: Set<string>, ids: string[] = []): Moved[] {
  const before = new Map(allItems(previous).map(({ id, start }) => [id, start]))
  return allItems(next)
    .filter(({ id, start }) => linked.has(id) && !ids.includes(id) && Math.abs(start - (before.get(id) ?? Infinity)) > 0.0005)
    .map(({ id, start }) => ({ id, start: rounded(start) })).sort((a, b) => a.start - b.start)
}
/** What a command makes of a project, after the linked items and all rules of an edit. */
export function perform(p: Project, command: Command, values: Values, loaded?: unknown): Outcome & { removed: number; moved: Moved[] } {
  const outcome = command.apply!(p, resolve(p, command, values), loaded)
  if (outcome.removed !== undefined) return { ...outcome, removed: outcome.removed, moved: outcome.moved ?? [] }
  const { own, trimmed } = outcome.follow ?? {}
  const linked = outcome.follow ? followMain(p, outcome.project, own, trimmed) : { project: outcome.project, removed: 0 }
  const { project, removed } = advance(p, linked.project)
  const unlinked = new Set(allItems(outcome.project)), followed = allItems(linked.project).filter((item) => !unlinked.has(item))
  return { ...outcome, project, removed: linked.removed + removed, moved: movedItems(p, project, new Set(followed.map(({ id }) => id)), outcome.ids) }
}
