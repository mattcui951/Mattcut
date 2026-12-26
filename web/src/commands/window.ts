import { Kept } from '../owner'
import { pace } from '../pace'
import { checkRevision, type Result } from '../session'
import { answered, busy, done, runIn, save, type Answer } from './answering'
import { codeOf, CommandError } from './command'
import { host, type Host } from './host'
import type { Open } from './page'
import type { Port } from './port'

/** `save` stores the project first. With `project` only that one is stored, or with null any, and not in the middle of a drag. */
export type Ask = { ask: true; save?: true; project?: string | null }
/** What the main process sends to the window. `project` is the id of the project that the command is for, and `last` says that it is not sent anywhere else. */
export type WindowMessage =
  | Ask
  | { show: string; words: string[]; notes: string[] }
  | { words: string[]; project: string | null; input?: string; last: boolean }

const patience = 5000
/** A window that is just starting can be opening the very project that it is to show. */
const patienceToShow = 30_000
const after = (time: number) => new Promise<undefined>((done) => setTimeout(done, time))

/** The editor, or nothing when it does not come in time. */
function editor(limit: number) {
  let timer: ReturnType<typeof setTimeout>
  return Promise.race([host.promise, new Promise<undefined>((done) => { timer = setTimeout(done, limit) })]).finally(() => clearTimeout(timer))
}

/** Waits for the end of a drag, and of what the window does with its waiting text. */
async function quiet({ busy: working, session }: Host, end: number) {
  for (; working() || session.busy; await after(20)) if (Date.now() >= end) throw busy()
}

/** Carries out a command on the project in the window. Without an answer the project is not here any more. */
export async function carryOut(message: WindowMessage, port?: Port): Promise<Answer | Open | undefined> {
  const limit = 'show' in message ? patienceToShow : patience, began = Date.now()
  const page = await editor(limit)
  if ('ask' in message) {
    if (!page?.session.ready) return {}
    const { session } = page
    if (message.project !== undefined) {
      if (message.project !== null && message.project !== session.project.id) return { id: session.project.id, name: session.project.name }
      try {
        await quiet(page, Date.now() + patience)
      } catch {
        return { id: session.project.id, name: session.project.name, busy: true }
      }
    }
    let unsaved: string | undefined
    if (message.save) await page.session.saved().catch((error) => { unsaved = error instanceof Error ? error.message : String(error) })
    const { id, name } = page.session.project
    return { id, name, unsaved }
  }
  return answered<Answer | undefined>(message.words, async (line) => {
    if (!page) throw busy()
    const { session } = page
    if (!('show' in message) && line.command !== 'state') await pace.wait(port?.signal)
    const rest = (end = Date.now() + patience) => quiet(page, end)
    await rest('show' in message ? began + limit : undefined)
    if ('show' in message) {
      if (session.project.id === message.show) checkRevision(line.ifRevision, session.revision)
      else await page.open(message.show).catch((error) => { throw error instanceof Kept ? new CommandError(error.code, error.message) : error })
      return done({ command: line.command, project: session.project, revision: session.revision, changed: false, notes: message.notes }, line)
    }
    const { id } = session.project
    if (message.project && message.project !== id) {
      if (message.last) throw busy()
      return
    }
    let result: Result
    try {
      result = await runIn(session, line, port, message.input, () => rest())
    } catch (error) {
      // Another project was opened meanwhile, so nothing was changed.
      if (!message.last && codeOf(error) === 4 && session.project.id !== id) return
      throw error
    }
    if (!result.changed) return done(result, line)
    await save(session)
    return { ...done(result, line), saved: true }
  })
}
