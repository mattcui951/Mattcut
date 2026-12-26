import type { Project } from '../project'
import { fileOf, find, load, movedItems, perform } from '.'
import { check, codeOf, CommandError, keyFor, type Command, type Values } from './command'

const stepLimit = 1000
type Step = { command: Command; values: Values; as?: string }
const reference = /^\$(\w+)(?:\[(\d+)\])?$/

/** Says in which step something went wrong. */
function inStep<T>(index: number, name: string, act: () => T): T {
  const failed = (error: unknown): never => {
    const { message, hint, problems } = error as CommandError
    throw new CommandError(codeOf(error), `Step ${index + 1} (${name}): ${message}`, hint, problems)
  }
  try {
    const result = act()
    return result instanceof Promise ? (result.catch(failed) as T) : result
  } catch (error) {
    return failed(error)
  }
}
const inBatch = ({ changes, history, unrecorded, name }: Command) => changes && !history && !unrecorded && name !== 'run'

function readSteps(text: string): Step[] {
  let list: unknown
  try {
    list = JSON.parse(text)
  } catch (error) {
    throw new CommandError(2, `The steps are not valid JSON. ${(error as Error).message}`)
  }
  if (!Array.isArray(list) || !list.length) throw new CommandError(2, 'The steps have to be a JSON list with at least one step.')
  if (list.length > stepLimit) throw new CommandError(2, `There are ${list.length} steps. At most ${stepLimit} go together.`)
  const names = new Set<string>()
  return list.map((step: Values | null, index) =>
    inStep(index, typeof step?.command === 'string' ? step.command : 'no command', () => {
      if (typeof step?.command !== 'string') throw new CommandError(2, 'A step needs a "command".')
      const { command: name, as, ...rest } = step, command = find(name)
      if (!inBatch(command)) throw new CommandError(2, 'This command cannot be a step.')
      const values = check(command, rest)
      for (const { word } of references(command, values)) if (!names.has(word)) throw new CommandError(2, `No earlier step is named "${word}".`)
      if (as !== undefined) {
        if (typeof as !== 'string' || !/^\w+$/.test(as)) throw new CommandError(2, '"as" needs a name of letters and digits.')
        if (names.has(as)) throw new CommandError(2, `Two steps are named "${as}".`)
        names.add(as)
      }
      return { command, values, as }
    }))
}
const named = (command: Command) => command.parameters.filter(({ type }) => type === 'item' || type === 'media').map(({ name }) => keyFor(name))
/** The results of earlier steps that the values name. */
const references = (command: Command, values: Values) =>
  named(command).flatMap((key) => [values[key] ?? []].flat()).flatMap((value: string) => {
    const [, word, place = '0'] = reference.exec(value) ?? []
    return word ? [{ value, word, place: Number(place) }] : []
  })
function insert(command: Command, values: Values, results: Map<string, string[]>): Values {
  const ids = new Map(references(command, values).map(({ value, word, place }) => {
    const id = results.get(word)![place]
    if (!id) throw new CommandError(3, `The step "${word}" has ${results.get(word)!.length} results, so there is no ${value}.`)
    return [value, id]
  }))
  const put = (value: string) => ids.get(value) ?? value
  return { ...values, ...Object.fromEntries(named(command).filter((key) => values[key]).map((key) => [key, Array.isArray(values[key]) ? values[key].map(put) : put(values[key])])) }
}

export const run: Command = {
  name: 'run',
  about: 'Runs many commands as one step to undo, or none of them.',
  details: [
    'The file has a JSON list of steps. Each step has a "command" and its parameters in camelCase, such as "mediaOnly". Repeated parameters take a list or one value.',
    '"as" names the result of a step. A later step uses "$name" for its first id and "$name[1]" for the next one.',
    'For split the ids are the new right halves, for add and import the new items on the timeline, or the sources with "mediaOnly".',
    `All commands that edit the project can be steps, except undo, redo, project rename and run. At most ${stepLimit} steps go together.`,
    'Example: [{ "command": "split", "item": "a1b2c3d4", "at": 3, "as": "second" }, { "command": "delete", "item": "$second" }]',
  ],
  examples: ['mattcut run steps.json --project current', 'mattcut run - --project current'],
  changes: true,
  parameters: [{ name: 'file', type: 'file', positional: true, needed: true, about: 'The file with the steps, or - for standard input.' }],
  async load({ file }, reading) {
    const steps = readSteps(await (await fileOf(file, reading)).text()), loaded: unknown[] = []
    for (const [index, { command, values }] of steps.entries()) loaded.push(await inStep(index, command.name, () => load(command, values, reading)))
    return { steps, loaded }
  },
  apply(p, _, { steps, loaded }: { steps: Step[]; loaded: unknown[] }) {
    const results = new Map<string, string[]>(), ids = new Set<string>(), linked = new Set<string>(), notes: string[] = [], problems: string[] = []
    let project: Project = p, removed = 0
    steps.forEach(({ command, values, as }, index) => inStep(index, command.name, () => {
      const done = perform(project, command, insert(command, values, results), loaded[index])
      project = done.project
      removed += done.removed
      for (const { id } of done.moved) linked.add(id)
      for (const id of done.ids ?? []) ids.add(id)
      if (as) results.set(as, done.ids ?? [])
      notes.push(...(done.notes ?? []).map((note) => `Step ${index + 1} (${command.name}): ${note}`))
      problems.push(...(done.problems ?? []))
    }))
    return { project, removed, moved: movedItems(p, project, linked, [...ids]), ids: [...ids], notes, problems }
  },
}
