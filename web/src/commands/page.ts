import { ascii, failure, helpFor, parse } from './cli'
import { CommandError } from './command'

/** The words of a command line, and what the main process knows: is the window open, and does another command run? */
export type Message = { words: string[]; window: boolean; busy: boolean }
/** What the program prints on standard output and standard error, and the code it ends with. */
export type Answer = { code: number; output: string; error: string; quit?: true }

export function carryOut({ words, window, busy }: Message): Answer {
  const end = words.indexOf('--'), json = words.slice(0, end < 0 ? undefined : end).includes('--json')
  let command: string | undefined
  try {
    const line = parse(words)
    command = line.command
    if (command === 'help' || command === 'commands') return { code: 0, output: helpFor(line), error: '' }
    if (command !== 'quit') throw new CommandError(6, 'This command is not ready yet.')
    if (window) throw new CommandError(4, 'The MattCut window is open, so MattCut was not closed.')
    if (busy) throw new CommandError(4, 'Another command is still running.')
    return { code: 0, output: json ? ascii({ ok: true, command, closed: true }) : 'MattCut was closed.', error: '', quit: true }
  } catch (error) {
    const { code, text } = failure(command, error, false)
    return { code, output: json ? failure(command, error, true).text : '', error: text }
  }
}
