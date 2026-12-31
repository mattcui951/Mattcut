import { footage } from '../compounds'
import type { Project } from '../project'
import { allItems } from '../selection'
import { trackRows } from '../tracks'
import type { Port } from './port'

/** 1 refused by an editing rule, 2 wrong use, 3 not found, 4 busy or changed meanwhile, 5 a file or an export failed, 6 MattCut could not start. */
export type Code = 1 | 2 | 3 | 4 | 5 | 6
/** Why a command was not carried out. `problems` has one sentence for each file that could not be read. */
export class CommandError extends Error {
  constructor(readonly code: Code, message: string, readonly hint?: string, readonly problems?: string[], cause?: string) {
    super(message, { cause })
  }
}
/** Every other error comes from the editing functions, so a rule refused the edit. */
export const codeOf = (error: unknown): Code => (error instanceof CommandError ? error.code : 1)

export const reasonOf = (error: unknown) => (error instanceof Error ? error.message : String(error))

export type Parameter = {
  /** As typed on the command line, without the dashes. */
  name: string
  type: 'item' | 'media' | 'track' | 'time' | 'number' | 'text' | 'choice' | 'switch' | 'file'
  about: string
  unit?: string
  needed?: true
  repeated?: true
  /** Stands without its name. */
  positional?: true
  /** Limits of a number, or of the length of a text. */
  min?: number
  max?: number
  whole?: true
  /** The words of a choice, or words that a track parameter takes besides tracks. */
  choices?: readonly (string | number)[]
  /** What happens without it. */
  default?: string
}
/** Values by the names of the parameters in camelCase. The parameters of a command say what each one is. */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export type Values = Record<string, any>
export type Outcome = {
  project: Project
  /** Linked items follow the main shots, except for the items the command moved itself, `own`. `trimmed` is a shot that changed at its start. */
  follow?: { own?: string[]; trimmed?: string }
  /** The items made or changed, in order. */
  ids?: string[]
  /** Where the interface puts the playhead. */
  time?: number
  /** Sentences for the person or agent. */
  notes?: string[]
  problems?: string[]
  /** Set when the project has passed the rules already. The number of linked items that were removed. */
  removed?: number
  /** Set together with `removed`. */
  moved?: Moved[]
}
/** A linked item that went along with its shot, and its new start. */
export type Moved = { id: string; start: number }
/** How a command from the command line gets its files. The interface hands over the files themselves. `project` is the project as it is before they are read. */
export type Reading = Partial<Pick<Port, 'read' | 'signal'>> & { project?: Project }
export type Command = {
  /** The words typed on the command line. */
  name: string
  about: string
  details?: string[]
  examples: string[]
  parameters: Parameter[]
  /** Edits the project. */
  changes: boolean
  /** Sentences for the start of the help: how to find a project, read it, bring in sources, look at the result and save it. Those of `look` become one. */
  guide?: { find?: string; read?: string; fill?: string; look?: string; save?: string }
  /** Refuses values that do not go together. */
  valid?: (values: Values) => void
  /** Reads files. The project can change until they are read. */
  load?: (values: Values, reading: Reading) => Promise<unknown>
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  apply?: (project: Project, values: Values, loaded: any) => Outcome
  /** Goes through the history of the session instead. */
  history?: 'undo' | 'redo'
  /** The change is not a step to undo. */
  unrecorded?: true
  /** What a command without changes answers, and the same as text. */
  read?: (project: Project, revision: number) => unknown
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  text?: (answer: any) => string
}

export const keyFor = (name: string) => name.replace(/-(\w)/g, (_, letter: string) => letter.toUpperCase())
export const shown = ({ name, positional }: Parameter) => (positional ? name : '--' + name)
export const longest = 86400
/** Seconds, or hours, minutes and seconds with colons. */
export function readTime(text: string): number {
  if (/^(\d+\.?\d*|\.\d+)$/.test(text)) return Number(text)
  const [, hours, minutes, seconds] = /^(?:(\d+):)?(\d+):(\d{2}(?:\.\d+)?)$/.exec(text) ?? []
  if (!seconds || Number(seconds) >= 60 || (hours && Number(minutes) >= 60)) return NaN
  return Number(hours ?? 0) * 3600 + Number(minutes) * 60 + Number(seconds)
}
/** The time as it is shown to people and agents. */
export const rounded = (value: number) => Math.round(value * 1000) / 1000

/** The word nearest to one that does not exist. */
export function nearest(word: string, words: string[]): string | undefined {
  const distance = (a: string, b: string) => {
    let row = Array.from({ length: b.length + 1 }, (_, i) => i)
    for (let i = 1; i <= a.length; i++)
      row = row.reduce<number[]>((next, up, j) => [...next, j ? Math.min(up + 1, next[j - 1] + 1, row[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1)) : i], [])
    return row[b.length]
  }
  const [best] = words.map((one) => ({ one, far: distance(word.toLowerCase(), one) })).sort((a, b) => a.far - b.far)
  return best && best.far <= Math.max(2, best.one.length / 2) ? best.one : undefined
}

function read(parameter: Parameter, value: unknown): unknown {
  const { type, min = -Infinity, max = Infinity, whole, choices, unit } = parameter, name = shown(parameter)
  const wrong = (needs: string) => new CommandError(2, `${name} needs ${needs}.`)
  const limits = () => (min === -Infinity ? '' : ` from ${min} to ${max}`) + (unit && type !== 'text' ? ` ${unit}` : '')
  if (type === 'switch') {
    if (typeof value !== 'boolean') throw new CommandError(2, `${name} takes no value.`)
    return value || undefined
  }
  if (type === 'choice') {
    const found = choices!.find((one) => String(one) === String(value))
    if (found === undefined) throw wrong(`one of these: ${choices!.join(', ')}`)
    return found
  }
  if (type === 'time' || type === 'number') {
    const number = typeof value === 'number' ? value : typeof value !== 'string' || !value.trim() ? NaN : type === 'time' ? readTime(value) : Number(value)
    if (type === 'time' && !(number >= 0 && number <= longest)) throw wrong('a time such as 12.5 or 1:02.5')
    if (!Number.isFinite(number) || number < min || number > max || (whole && !Number.isInteger(number))) throw wrong(`a ${whole ? 'whole ' : ''}number${limits()}`)
    return number
  }
  if (type === 'file') {
    if (!(value instanceof Blob) && (typeof value !== 'string' || !value)) throw wrong('a file')
    return value
  }
  if (typeof value !== 'string' || (type !== 'text' && !value)) throw wrong(type === 'text' ? 'a text' : `the id of ${type === 'item' ? 'an item' : type === 'media' ? 'a source in Media' : 'a track'}`)
  if (value.length < min || value.length > max) throw wrong(max === Infinity ? `at least ${min} character${min === 1 ? '' : 's'}` : `${min} to ${max} characters`)
  return value
}
/** Checks values against the parameters, and turns written numbers and times into numbers. */
export function check(command: Command, values: Values): Values {
  const checked: Values = {}, known = new Map(command.parameters.map((one) => [keyFor(one.name), one]))
  for (const [key, value] of Object.entries(values)) {
    if (value === undefined) continue
    const parameter = known.get(key)
    if (!parameter) {
      const near = nearest(key, [...known.keys()])
      throw new CommandError(2, `${command.name} has no parameter "${key}".`, near && `Did you mean "${near}"?`)
    }
    const list = parameter.repeated ? (Array.isArray(value) ? value : [value]).map((one) => read(parameter, one)) : read(parameter, value)
    checked[key] = parameter.type === 'item' && Array.isArray(list) ? [...new Set(list)] : list
  }
  for (const [key, parameter] of known) {
    const { [key]: value } = checked
    if (Array.isArray(value) ? !value.length : parameter.needed && value === undefined) throw new CommandError(2, `${command.name} needs ${shown(parameter)}.`, command.examples[0])
  }
  command.valid?.(checked)
  return checked
}
/** Refuses values unless exactly one of some parameters is there. */
export function exactlyOne(values: Values, names: string[]) {
  if (names.filter((name) => values[keyFor(name)] !== undefined).length !== 1)
    throw new CommandError(2, `Use exactly one of ${names.map((name) => '--' + name).join(', ')}.`)
}

/** The whole id for an id or its first characters. */
export function findId(wanted: string, ids: string[], what: string, hint?: string): string {
  if (ids.includes(wanted)) return wanted
  const fits = wanted.length < 4 ? [] : ids.filter((id) => id.startsWith(wanted))
  if (fits.length > 1) throw new CommandError(2, `Several ids begin with "${wanted}".`, 'Use one of these: ' + fits.join(', '))
  if (!fits.length) throw new CommandError(3, `There is no ${what} with the id "${wanted}".`, hint)
  return fits[0]
}
const readState = 'Read state for the ids.'
/** Finds the items, sources and tracks that the values name. */
export function resolve(p: Project, command: Command, values: Values): Values {
  const found = { ...values }
  for (const { name, type, choices } of command.parameters) {
    const key = keyFor(name), { [key]: value } = values
    if (value === undefined) continue
    if (type === 'item') {
      const ids = allItems(p).map(({ id }) => id), one = (id: string) => findId(id, ids, 'item', readState)
      found[key] = Array.isArray(value) ? [...new Set(value.map(one))] : one(value)
    }
    if (type === 'media') found[key] = findId(value, footage(p).map(({ id }) => id), 'source', readState)
    if (type === 'track' && !choices?.includes(value)) {
      const rows = trackRows(p.tracks)
      found[key] = rows.find((row) => row.name.toLowerCase() === value.toLowerCase())?.track.id ?? findId(value, rows.map(({ track }) => track.id), 'track', `The tracks are: ${rows.map((row) => row.name).join(', ')}.`)
    }
  }
  return found
}
