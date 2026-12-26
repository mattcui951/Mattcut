import type { Result } from '../session'
import { commands } from '.'
import { check, codeOf, CommandError, keyFor, nearest, reasonOf, shown, type Command, type Moved, type Parameter, type Values } from './command'
import { libraryCommands } from './library'
import { outputCommands } from './output'
import { hintFor, inCommands } from './sentences'
import { short } from './state'

const program = 'mattcut'
/** What every command takes. */
const options: Parameter[] = [
  { name: 'project', type: 'text', needed: true, min: 1, max: 200, about: 'The project: its id, the first characters of the id, its exact name, or current for the one open in the window.' },
  { name: 'json', type: 'switch', about: 'Answers with one JSON object.' },
  { name: 'if-revision', type: 'number', whole: true, min: 0, max: Number.MAX_SAFE_INTEGER, about: 'Goes on only while the project still has this revision.' },
]
const firstLine = 'On Windows the output begins with one empty line, which JSON readers accept.'
/** Commands that need no project and no window. */
const plain: Command[] = [
  { name: 'help', about: 'Shows how to work, or everything about one command.', examples: ['mattcut help', 'mattcut help move'], parameters: [{ name: 'command', type: 'text', positional: true, about: 'The command.' }], changes: false },
  { name: 'commands', about: 'Lists all commands. With --json it has all their parameters.', details: [firstLine], examples: ['mattcut commands --json'], parameters: [], changes: false },
  { name: 'quit', about: 'Closes MattCut when it runs without a window.', examples: ['mattcut quit'], parameters: [], changes: false },
]
const listed: (Command & { alone?: true })[] = [...commands, ...libraryCommands, ...outputCommands, ...plain]
const needsProject = ({ name }: Pick<Command, 'name'>) => !listed.find((one) => one.name === name)?.alone && !plain.some((one) => one.name === name)
const codes = {
  0: 'done', 1: 'refused by an editing rule', 2: 'wrong use', 3: 'not found', 4: 'busy, or the project changed meanwhile',
  5: 'a file could not be read or written or exists already, or an export failed', 6: 'MattCut could not start',
}

export type Line = {
  command: string
  values: Values
  project?: string
  json: boolean
  ifRevision?: number
  /** The names of the values that are paths of files. A path of - is standard input. */
  files: string[]
}

function commandOf(words: string[]): { command: Command; rest: string[] } {
  if (!words.length) return { command: plain[0], rest: [] }
  for (const count of [2, 1]) {
    const command = listed.find(({ name }) => name === words.slice(0, count).join(' '))
    if (command) return { command, rest: words.slice(count) }
  }
  const names = listed.map(({ name }) => name), near = nearest(words.slice(0, 2).join(' '), names.filter((name) => name.includes(' '))) ?? nearest(words[0], names)
  throw new CommandError(2, `There is no command "${words[0]}".`, near ? `Did you mean "${near}"?` : `See ${program} help.`)
}

/** Reads the words after the program name. */
export function parse(words: string[]): Line {
  const { command, rest } = commandOf(words)
  const known = [...command.parameters, ...options], raw = new Map<Parameter, unknown>()
  const see = `See ${program} help ${command.name}.`
  const give = (parameter: Parameter, value: unknown, extra: string) => {
    if (!parameter.repeated && raw.has(parameter)) throw new CommandError(2, `${command.name} takes ${shown(parameter)} only once.`, extra)
    raw.set(parameter, parameter.repeated ? [...((raw.get(parameter) as unknown[]) ?? []), ...(parameter.type === 'item' ? (value as string).split(',').filter(Boolean) : [value])] : value)
  }
  let ended = false
  for (let i = 0; i < rest.length; i++) {
    const word = rest[i]
    if (ended || word === '-' || !word.startsWith('-')) {
      const parameter = command.parameters.find(({ positional }) => positional)
      if (!parameter) throw new CommandError(2, `${command.name} does not take "${word}".`, see)
      const first = command === plain[0] ? (raw.get(parameter) as string | undefined) : undefined
      // The help of a command with two words.
      if (first && !first.includes(' ')) raw.set(parameter, first + ' ' + word)
      else give(parameter, word, 'Put quotes around a text with spaces.')
      continue
    }
    if (word === '--') {
      ended = true
      continue
    }
    const equals = word.indexOf('='), name = equals < 0 ? word : word.slice(0, equals)
    const parameter = known.find((one) => !one.positional && shown(one) === name)
    if (!parameter) {
      const near = nearest(name, known.filter(({ positional }) => !positional).map(shown))
      throw new CommandError(2, `${command.name} has no parameter "${name}".`, near ? `Did you mean "${near}"?` : see)
    }
    if (parameter.type === 'switch') {
      if (equals >= 0) throw new CommandError(2, `${name} takes no value.`, see)
      give(parameter, true, see)
      continue
    }
    const value = equals < 0 ? rest[++i] : word.slice(equals + 1)
    if (value === undefined) throw new CommandError(2, `${name} needs a value.`, see)
    give(parameter, value, see)
  }
  const pick = (list: Parameter[]) => Object.fromEntries(list.filter((one) => raw.has(one)).map((one) => [keyFor(one.name), raw.get(one)]))
  const values = check(command, pick(command.parameters))
  const { project, json = false, ifRevision } = check({ ...command, valid: undefined, parameters: options.map((one) => ({ ...one, needed: undefined })) }, pick(options))
  if (project === undefined && needsProject(command)) throw new CommandError(2, `${command.name} needs --project.`, 'Use --project current for the project that is open in the window.')
  if (values.command !== undefined && command === plain[0]) commandOf(values.command.split(' '))
  return {
    command: command.name, values, json, files: command.parameters.filter(({ type, name }) => type === 'file' && values[keyFor(name)] !== undefined).map(({ name }) => keyFor(name)),
    ...(project !== undefined && { project }), ...(ifRevision !== undefined && { ifRevision }),
  }
}

/** One object in ASCII, so that no terminal can damage it. */
export const ascii = (value: unknown) => JSON.stringify(value).replace(/[^\0-\x7f]/g, (letter) => '\\u' + letter.charCodeAt(0).toString(16).padStart(4, '0'))
const namedAtMost = 5
const movedLine = (moved: Moved[]) =>
  `Moved ${moved.length} linked ${moved.length === 1 ? 'item' : 'items'}: ${moved.slice(0, namedAtMost).map(({ id, start }) => `${short(id)} to ${start} s`).join(', ')}${moved.length > namedAtMost ? ` and ${moved.length - namedAtMost} more` : ''}.`
/** The answer to a command that was carried out. */
export function answer({ command, project, revision, value, changed, ids, notes, problems, removed, moved }: Result, json: boolean): string {
  const all = [...[...problems, ...notes].map(inCommands), ...(moved.length ? [movedLine(moved)] : []), ...(removed ? [`Removed ${removed} linked ${removed === 1 ? 'item' : 'items'}.`] : [])]
  if (json) return ascii({ ok: true, command, project, revision, result: value ?? { changed, ids, ...(moved.length && { moved }) }, notes: all })
  const done = value !== undefined ? listed.find(({ name }) => name === command)!.text!(value) : command === 'project open' ? 'The project is open in the window.' : !changed ? 'Nothing changed.' : `Done: ${command}${ids.length ? '  ' + ids.map(short).join(', ') : ''}`
  return [done, ...all].join('\n')
}
/** The answer to a command that failed, and the code the program ends with. */
export function failure(command: string | undefined, error: unknown, json: boolean) {
  const code = codeOf(error), said = reasonOf(error), message = inCommands(said), { hint = hintFor(said), cause, ...more } = (error ?? {}) as Partial<CommandError>
  const why = typeof cause === 'string' ? inCommands(cause) : undefined, problems = more.problems?.map(inCommands)
  return { code, text: json ? ascii({ ok: false, command, code, message, ...(why && { cause: why }), ...(hint && { hint }), ...(problems && { problems }) }) : ['Error: ' + message, why, hint].filter(Boolean).join('\n') }
}

const columns = (rows: string[][]) => {
  const width = Math.max(...rows.map(([name]) => name.length))
  return rows.map(([name, ...rest]) => `  ${name.padEnd(width)}  ${rest.join(' ')}`)
}
const placeholder = ({ type, choices, name }: Parameter) =>
  type === 'switch' ? '' : `<${type === 'choice' ? choices!.join('|') : type === 'track' ? ['track', ...(choices ?? [])].join('|') : type === 'text' || type === 'file' ? name.replace(/s$/, '') : type === 'number' ? 'number' : type}>`
const typed = (parameter: Parameter) => (parameter.positional ? placeholder(parameter) : [shown(parameter), placeholder(parameter)].filter(Boolean).join(' '))
const usage = ({ name, parameters }: Pick<Command, 'name' | 'parameters'>) =>
  [program, name, ...[...parameters, ...(needsProject({ name }) ? options.slice(0, 1) : [])].map((one) => (one.needed ? typed(one) : `[${typed(one)}]`) + (one.repeated ? '...' : ''))].join(' ')
function parameterLine(parameter: Parameter) {
  const { about, needed, repeated, type, min, max, unit, default: without } = parameter
  const limits = type === 'number' && min !== undefined && max !== undefined && max < Number.MAX_SAFE_INTEGER ? [`${min} to ${max}${unit ? ' ' + unit : ''}`]
    : type === 'text' && min !== undefined && max !== undefined ? [`${min} to ${max} characters`] : unit ? [unit === 's' ? 'seconds' : unit] : []
  const facts = [...(needed ? ['needed'] : []), ...(repeated ? ['repeatable'] : []), ...limits, ...(without ? ['without it: ' + without] : [])]
  return [typed(parameter), about + (facts.length ? ` (${facts.join(', ')})` : '')]
}
const list = () => columns(listed.map(({ name, about }) => [name, about]))

function overview(): string {
  const guides = (step: keyof NonNullable<Command['guide']>) => listed.flatMap(({ guide }) => guide?.[step] ?? [])
  const steps = [
    ...guides('find'), 'Name it with --project: its id, its exact name, or current for the one open in the window.', ...guides('read'), ...guides('fill'),
    'Change it with the commands below. Each one is a step that undo takes back. Many steps go together with run.', guides('look').join(', and '), ...guides('save'),
  ]
  return [
    'MattCut edits videos from the command line.', '', 'How to work', ...steps.map((step, i) => `  ${i + 1}. ${step}`), '',
    'Commands', ...list(), '', `See ${program} help <command> for its parameters and examples.`, '',
    'For every command that works on a project', ...columns(options.map(parameterLine)), '',
    'Times are seconds, such as 12.5, or minutes and seconds, such as 1:02.5. Ids can be shortened to 4 or more characters.', '',
    firstLine, '',
    'Exit codes', ...columns(Object.entries(codes)),
  ].join('\n')
}
function about(command: Command): string {
  const { details = [], parameters, examples } = command
  return [
    command.about, '', usage(command), ...(details.length ? ['', ...details] : []),
    ...(parameters.length ? ['', 'Parameters', ...columns(parameters.map(parameterLine))] : []), '', 'Examples', ...examples.map((one) => '  ' + one),
  ].join('\n')
}
const described = ({ name, about, details = [], examples, changes, parameters }: Command) => ({ name, about, details, usage: usage({ name, parameters }), examples, changes, parameters })

/** The answers of help and commands, which come from the entries alone. */
export function helpFor({ command: asked, values, json }: Pick<Line, 'command' | 'values' | 'json'>): string {
  const one = asked === 'help' && values.command ? commandOf(values.command.split(' ')).command : undefined
  if (json) return ascii({ ok: true, command: asked, result: one ? described(one) : { commands: listed.map(described), options, codes } })
  return one ? about(one) : asked === 'help' ? overview() : list().join('\n')
}
