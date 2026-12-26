import { CommandError } from '../src/commands/command'
import type { Port } from '../src/commands/port'

/** The main process of a command, with files in memory by their paths. A text is why a file cannot be read. */
export function madeUpFiles(files: Record<string, File | string> = {}) {
  const stop = new AbortController(), written = new Map<string, Blob>(), log: string[] = []
  const port: Port = {
    signal: stop.signal,
    progress: (text) => void log.push(text),
    async read(paths) {
      log.push('read ' + paths.join(' '))
      return paths.map((path) => files[path] ?? `${path} does not exist.`)
    },
    async target(out, overwrite) {
      log.push('target ' + out)
      if (written.has(out) && !overwrite) throw new CommandError(5, `${out} exists already.`, 'Add --overwrite to replace it.')
      return 'C:/x/' + out
    },
    async save(blob, out) {
      log.push('save ' + out)
      written.set(out, blob)
    },
  }
  return { port, stop, written, log, at: files }
}
export const captions = (name: string, text = 'One') => new File([`1\n00:00:01,000 --> 00:00:02,000\n${text}\n`], name)
