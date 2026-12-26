import { sizeText } from '../export-file'
import { CommandError } from './command'

/** What a page cannot do itself, and asks the main process for. Paths are as the person typed them. */
export type Port = {
  /** Stops the command, because its client has left. */
  signal: AbortSignal
  progress: (text: string) => void
  /** The files at these paths. For one that cannot be read, a sentence that says why. */
  read: (paths: string[]) => Promise<(File | string)[]>
  /** The whole path of a file to write. Refuses one that cannot be written, or must not be replaced. */
  target: (out: string, overwrite?: boolean) => Promise<string>
  save: (blob: Blob, out: string, overwrite?: boolean) => Promise<void>
}
type Question =
  | { asks: 'progress'; text: string }
  | { asks: 'read'; paths: string[]; input: string }
  | { asks: 'target'; out: string; overwrite?: boolean }
  | { asks: 'expect'; url: string; size: number; out: string; overwrite?: boolean }
  | { asks: 'saved' }
/** Why a file was not written. `free` is the space on its disk. */
type Refusal = { problem?: 'exists' | 'folder' | 'no folder' | 'unwritten'; folder?: string; free?: number }
type Ask = <T>(question: Question) => Promise<T>

const unread = {
  missing: (path: string) => `${path} does not exist.`,
  folder: (path: string) => `${path} is a folder.`,
  unreadable: (path: string) => `${path} could not be read.`,
}
function refuse({ problem, folder, free }: Refusal, out: string) {
  if (problem === 'exists') throw new CommandError(5, `${out} exists already.`, 'Add --overwrite to replace it.')
  if (problem === 'folder') throw new CommandError(5, unread.folder(out))
  if (problem === 'no folder') throw new CommandError(5, `The folder ${folder} does not exist.`)
  if (problem) throw new CommandError(5, `${out} could not be written.`, free === undefined ? undefined : `${sizeText(free)} are free on this disk.`)
}

/** The port of a command that asks its questions this way. */
export const portOf = (ask: Ask, signal: AbortSignal): Port => ({
  signal,
  progress: (text) => void ask({ asks: 'progress', text }).catch(() => {}),
  async read(paths) {
    const input = document.createElement('input')
    Object.assign(input, { type: 'file', multiple: true, hidden: true, id: 'mattcut-' + crypto.randomUUID() })
    document.body.append(input)
    try {
      const { tools, found = [] } = await ask<{ tools?: true; found?: ('file' | keyof typeof unread)[] }>({ asks: 'read', paths, input: input.id })
      if (tools) throw new CommandError(4, 'The developer tools of MattCut are open, so it cannot read files.', 'Close them and try again.')
      const files = [...input.files!]
      return paths.map((path, i) => {
        const { [i]: kind } = found
        return kind === 'file' ? files.shift() ?? unread.unreadable(path) : unread[kind](path)
      })
    } finally {
      input.remove()
    }
  },
  async target(out, overwrite) {
    const { path, ...refusal } = await ask<Refusal & { path: string }>({ asks: 'target', out, overwrite })
    refuse(refusal, out)
    return path
  },
  async save(blob, out, overwrite) {
    const url = URL.createObjectURL(blob)
    try {
      await ask({ asks: 'expect', url, size: blob.size, out, overwrite })
      Object.assign(document.createElement('a'), { href: url, download: 'file' }).click()
      refuse(await ask<Refusal>({ asks: 'saved' }), out)
    } finally {
      URL.revokeObjectURL(url)
    }
  },
})

/** A command that talks with the main process. It gets a question or the end of the command for each message that it sends. */
class Talk {
  private readonly stopped = new AbortController()
  private readonly gone = new Promise<never>((_, failed) => this.stopped.signal.addEventListener('abort', () => failed(this.stopped.signal.reason)))
  private last: Promise<unknown> = Promise.resolve()
  private put!: (question: Question) => void
  private answer!: (value: never) => void
  private next = this.question()
  private readonly end: Promise<unknown>
  constructor(work: (port: Port) => Promise<unknown>) {
    this.gone.catch(() => {})
    // What was asked last, such as the progress, arrives before the end.
    this.end = work(portOf(this.ask, this.stopped.signal)).then((value) => this.last.then(() => value))
  }
  private question() {
    return new Promise<Question>((done) => { this.put = done })
  }
  private ask: Ask = <T>(question: Question) => {
    const asked = this.last.then(() => {
      this.stopped.signal.throwIfAborted()
      const answered = new Promise<T>((done) => { this.answer = done })
      this.put(question)
      return Promise.race([answered, this.gone])
    })
    this.last = asked.catch(() => {})
    return asked
  }
  listen() { return Promise.race([this.next, this.end]) }
  reply(value: unknown) {
    this.next = this.question()
    this.answer(value as never)
    return this.listen()
  }
  stop() { this.stopped.abort() }
  onEnd(act: () => void) { this.end.then(act, act) }
}

type Part = { job: string; stop?: true; answer?: unknown }
const talks = new Map<string, Talk>()
/** Begins a command, or goes on with one. */
export function converse<M>(message: M & Part, work: (message: M, port: Port) => Promise<unknown>): Promise<unknown> | undefined {
  const { job } = message, known = talks.get(job)
  if (message.stop) return void known?.stop()
  if ('answer' in message) {
    // Only a command that was stopped ends before its answer comes. Nobody reads what it says.
    return known ? known.reply(message.answer) : Promise.resolve({ code: 4, output: '', error: '' })
  }
  const talk = new Talk((port) => work(message, port))
  talks.set(job, talk)
  talk.onEnd(() => talks.delete(job))
  return talk.listen()
}
