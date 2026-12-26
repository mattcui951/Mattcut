import { folderConnected } from '../draft-folder'
import { newProject, storedDefaults } from '../new-project'
import { Kept, Owner } from '../owner'
import * as saved from '../project'
import { checkRevision } from '../session'
import { answered, busy as busyInWindow, done, made, notMade, reasonOf, runIn, save, type Answer } from './answering'
import { ascii, helpFor, type Line } from './cli'
import { CommandError } from './command'
import { copyOf, findProject, isOld, projectLines, type Listed } from './library'
import type { Port } from './port'
import { Sessions } from './sessions'

/** The project in the window. Nothing in it means that the window has none yet. */
export type Open = { id?: string; name?: string; unsaved?: string }
/**
 * The words of a command line, and what the main process knows: is the window open, and does another command run?
 * `open` is what the window answered when it was asked. `input` is standard input in Base64.
 */
export type Message = { words: string[]; window: boolean; busy: boolean; input?: string; open?: Open }
/** What the main process does before there is an answer: ask the window, run the command there, or show a project there. */
export type Step = { ask: true; save?: true } | { inWindow: string | null } | { show: string; notes: string[] }

const openInWindow = () => new CommandError(1, 'This project is open in the window. Open another one there first.')
let own: Sessions | undefined
const mine = () => (own ??= new Sessions(saved, (asked) => new Owner(asked, new BroadcastChannel('mattcut-projects'), navigator.locks), folderConnected))

/** Carries out a command in the hidden page. */
export const carryOut = (message: Message, port?: Port, sessions?: Sessions): Promise<Answer | Step> =>
  answered<Answer | Step>(message.words, async (line) => {
    const { command, json } = line, { window, busy } = message
    if (command === 'help' || command === 'commands') return { code: 0, output: helpFor(line), error: '' }
    if (command === 'quit') {
      if (window) throw new CommandError(4, 'The MattCut window is open, so MattCut was not closed.')
      if (busy) throw new CommandError(4, 'Another command is still running.')
      return { code: 0, output: json ? ascii({ ok: true, command, closed: true }) : 'MattCut was closed.', error: '', quit: true }
    }
    return work(line, message, sessions ?? mine(), port)
  })

async function work(line: Line, message: Message, sessions: Sessions, port?: Port): Promise<Answer | Step> {
  const { command, values, project: wanted = '', ifRevision } = line, { store } = sessions, { window, open = {} } = message
  /** The answer to a command that worked on a project here. */
  const answer = async (result: Parameters<typeof done>[0]) => {
    const later = result.changed !== false && await sessions.inFolder()
    return done(later ? { ...result, notes: [...(result.notes ?? []), 'The drafts folder is updated when the project is next opened in the MattCut window.'] } : result, line)
  }
  if (command === 'project new') {
    const { name, ...settings } = values, project = { ...newProject(storedDefaults()), ...settings, name }
    await made(() => store.saveProject(project))
    return answer({ command, project, revision: 0, ids: [project.id] })
  }
  if (window && !message.open) return { ask: true, ...(command === 'project duplicate' && { save: true as const }) }
  if (command === 'projects') {
    const drafts = (await store.projects()).filter(({ deleted }) => deleted === !!values.deleted)
    const list = drafts.map(({ id, name, updated, original }): Listed => ({ id, name, updated: new Date(updated).toISOString(), open: id === open.id, original }))
    return { code: 0, output: line.json ? ascii({ ok: true, command, result: { projects: list }, notes: [] }) : projectLines(list, !!values.deleted), error: '' }
  }

  const inLibrary = command === 'project duplicate' || command === 'project delete' || command === 'project undelete'
  const deleted = command === 'project undelete' || !!values.forGood
  let id: string
  if (wanted === 'current' && !deleted) {
    if (!window) throw new CommandError(3, 'No project is open in a window.', 'Use mattcut projects to find one.')
    if (!inLibrary && command !== 'project open') return { inWindow: null }
    if (!open.id) throw busyInWindow()
    id = open.id
  } else id = wanted === open.id && !deleted ? wanted : findProject(wanted, await store.projects(), deleted).id

  if (id === open.id) {
    if (command === 'project delete') throw openInWindow()
    if (command === 'project open') return { show: id, notes: [] }
    if (!inLibrary) return { inWindow: id }
    if (open.unsaved !== undefined) throw notMade(open.unsaved)
  }
  return sessions.use(id, async () => {
    // Read again, because the commands before this one can have changed it.
    const drafts = await store.projects(), draft = findProject(id, drafts, deleted), copy = copyOf(draft, drafts)
    if (inLibrary) return change(id)
    if (copy) throw new CommandError(1, 'This is the original from before an update, which stays as it is.', copy.id)
    if (isOld(draft)) return withCopy()
    if (command === 'project open') {
      const session = sessions.has(id) ? await sessions.get(id) : undefined
      checkRevision(ifRevision, session?.revision ?? draft.revision ?? 0)
      return { show: id, notes: [] }
    }
    try {
      const session = await sessions.get(id), result = await runIn(session, line, port, message.input)
      if (result.changed) await save(session)
      return await answer(result)
    } catch (error) {
      // The window has opened it meanwhile.
      if (error instanceof Kept) return { inWindow: id }
      throw error
    }

    /** The original is never written again, so the command works on a copy. Without a change to make there is none. */
    async function withCopy(): Promise<Answer | Step> {
      const { project, revision } = await store.restore(id), reads = command === 'state'
      const session = sessions.make(reads ? { ...project, id, upgradedFrom: undefined } : project, revision)
      let kept = false
      try {
        const notes = [`The project is from an older version, so a copy was made. Its id is ${project.id}.`]
        if (command === 'project open') {
          checkRevision(ifRevision, session.revision)
          await made(() => session.saved(true))
          return { show: project.id, notes }
        }
        const result = await runIn(session, line, port, message.input)
        if (reads) return done(result, line)
        await sessions.adopt(session)
        kept = true
        return await answer({ ...result, notes: [...result.notes, ...notes] })
      } finally {
        if (!kept) session.close()
      }
    }
    async function change(id: string): Promise<Answer> {
      const { name } = draft, session = sessions.has(id) ? await sessions.get(id) : undefined
      checkRevision(ifRevision, session?.revision ?? draft.revision ?? 0)
      if (command === 'project duplicate') {
        if (session) await made(() => session.saved())
        // As in the Projects dialog the copy does not become the project that opens next.
        const next = open.id ?? drafts.find((one) => !one.original && !one.deleted)?.id ?? id
        const project = await made(() => store.duplicateProject(id, next))
        return answer({ command, project, revision: 0, ids: [project.id] })
      }
      await sessions.close(id).catch((error) => {
        throw new CommandError(5, 'The project was not deleted, because its last change could not be saved. ' + reasonOf(error))
      })
      try {
        await sessions.lock(id)
        const [now] = (await store.projects()).filter((one) => one.id === id), revision = now?.revision ?? 0
        checkRevision(ifRevision, revision)
        await (command === 'project undelete' ? store.undelete(id) : deleted ? store.removeForGood([id]) : store.deleteProject(id))
        return done({ command, project: { id, name }, revision }, line)
      } catch (error) {
        throw error instanceof Kept ? openInWindow() : error
      } finally {
        sessions.owner.letGo(id)
      }
    }
  })
}
