import { folderConnected } from '../draft-folder'
import { newProject, storedDefaults } from '../new-project'
import { Kept, Owner } from '../owner'
import { pace } from '../pace'
import { unpackProject } from '../portable'
import * as saved from '../project'
import { checkRevision } from '../session'
import { answered, busy as busyInWindow, done, made, notMade, runIn, save, type Answer } from './answering'
import { ascii, helpFor, type Line } from './cli'
import { CommandError, reasonOf } from './command'
import { fileOf } from '.'
import { copyOf, findProject, isOld, listedVersions, projectLines, type Listed } from './library'
import { outputNamed } from './output'
import type { Port } from './port'
import { Sessions } from './sessions'
import type { Ask } from './window'

/** The project in the window. Nothing in it means that the window has none yet. */
export type Open = { id?: string; name?: string; unsaved?: string; busy?: true }
/**
 * The words of a command line, and what the main process knows: is the window open, and does another command run?
 * `open` is what the window answered when it was asked. `input` is standard input in Base64.
 */
export type Message = { words: string[]; window: boolean; busy: boolean; input?: string; open?: Open }
/** What the main process does before there is an answer: ask the window, run the command there, or show a project there. */
export type Step = Ask | { inWindow: string | null } | { show: string; notes: string[] }

const openInWindow = () => new CommandError(1, 'This project is open in the window. Open another one there first.')
let own: Sessions | undefined
function mine() {
  if (!own) {
    own = new Sessions(saved, (asked) => new Owner(asked, new BroadcastChannel('mattcut-projects'), navigator.locks), folderConnected)
    void saved.startVersions().catch(() => {})
  }
  return own
}

/** Carries out a command in the hidden page. */
export async function carryOut(message: Message, port?: Port, sessions?: Sessions): Promise<Answer | Step> {
  const reply = await answered<Answer | Step>(message.words, async (line) => {
    const { command, json } = line, { window, busy } = message
    if (command === 'help' || command === 'commands') return { code: 0, output: helpFor(line), error: '' }
    if (command === 'quit') {
      if (window) throw new CommandError(4, 'The MattCut window is open, so MattCut was not closed.')
      if (busy) throw new CommandError(4, 'Another command is still running.')
      return { code: 0, output: json ? ascii({ ok: true, command, closed: true }) : 'MattCut was closed.', error: '', quit: true }
    }
    return work(line, message, sessions ?? mine(), port)
  })
  return pace.take() ? { ...reply, saved: true } : reply
}

const isCopyOf = (id: string) => new CommandError(1, 'This is the original from before an update, which stays as it is.', id)
const copyNote = (id: string) => `The project is from an older version, so a copy was made. Its id is ${id}.`
function freeFiles({ clips }: saved.Project) {
  for (const { url } of clips) if (url.startsWith('blob:')) URL.revokeObjectURL(url)
}
/** The project as it is saved now, with files of its own, so that nothing that happens later touches it. */
async function savedProject(id: string, sessions: Sessions, notes: string[]) {
  const { store } = sessions, drafts = await store.projects(), draft = findProject(id, drafts), copy = copyOf(draft, drafts)
  if (copy) throw isCopyOf(copy.id)
  if (sessions.has(id)) await save(await sessions.get(id))
  if (!isOld(draft)) return store.restore(id)
  const { project, revision } = await store.restore(id)
  await sessions.adopt(sessions.make(project, revision))
  notes.push(copyNote(project.id))
  return store.restore(project.id)
}

async function work(line: Line, message: Message, sessions: Sessions, port?: Port): Promise<Answer | Step> {
  const { command, values, project: wanted = '', ifRevision } = line, { store } = sessions, { window, open = {} } = message
  /** The answer to a command that worked on a project here. */
  const answer = async (result: Parameters<typeof done>[0]) => {
    const later = result.changed !== false && await sessions.inFolder()
    return done(later ? { ...result, notes: [...(result.notes ?? []), 'The drafts folder is updated when the project is next opened in the MattCut window.'] } : result, line)
  }
  if (command === 'project new' || command === 'project load') await pace.wait(port?.signal)
  if (command === 'project new') {
    const { name, ...settings } = values, project = { ...newProject(storedDefaults()), ...settings, name }
    await made(() => store.saveProject(project))
    return answer({ command, project, revision: 0, ids: [project.id] })
  }
  if (command === 'project load') {
    const file = await fileOf(values.file, port!), project = await unpackProject(file).catch((error) => { throw new CommandError(5, reasonOf(error)) })
    try {
      port!.signal.throwIfAborted()
      await made(() => store.saveProject(project))
      return await answer({ command, project, revision: 0, ids: [project.id] })
    } finally {
      freeFiles(project)
    }
  }
  const output = outputNamed(command)
  if (window && !message.open && output) return { ask: true, save: true, project: wanted === 'current' ? null : findProject(wanted, await store.projects()).id }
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
    if (!inLibrary && !output && command !== 'project open' && command !== 'project versions') return { inWindow: null }
    if (!open.id) throw busyInWindow()
    id = open.id
  } else id = wanted === open.id && !deleted ? wanted : findProject(wanted, await store.projects(), deleted).id

  if (command === 'project versions') {
    const drafts = await store.projects(), draft = findProject(id, drafts), copy = copyOf(draft, drafts), { name, revision = 0 } = draft
    if (copy) throw isCopyOf(copy.id)
    checkRevision(ifRevision, revision)
    return done({ command, project: { id, name }, revision, value: listedVersions(await store.versions?.list(id) ?? []) }, line)
  }
  if (id === open.id) {
    if (command === 'project delete') throw openInWindow()
    if (command === 'project open') return { show: id, notes: [] }
    if (output) {
      if (open.busy) throw busyInWindow()
      if (open.unsaved !== undefined) throw new CommandError(5, 'The project could not be saved in the window. ' + open.unsaved)
    } else if (!inLibrary) return { inWindow: id }
    if (open.unsaved !== undefined) throw notMade(open.unsaved)
  }
  if (output) {
    const path = await port!.target(values.out, values.overwrite), notes: string[] = []
    const { project, revision } = await sessions.use(id, () => savedProject(id, sessions, notes))
    try {
      checkRevision(ifRevision, revision)
      const value = await output.write(project, values, path, port!, (note) => void notes.push(note))
      return done({ command, project, revision, value, notes }, line)
    } finally {
      freeFiles(project)
    }
  }
  // Holds no project while it waits. Much can have changed after it, so the command begins again.
  if (command !== 'state' && command !== 'project open' && await pace.wait(port?.signal)) return { ask: true, ...(command === 'project duplicate' && { save: true as const }) }
  return sessions.use(id, async () => {
    // Read again, because the commands before this one can have changed it.
    const drafts = await store.projects(), draft = findProject(id, drafts, deleted), copy = copyOf(draft, drafts)
    if (inLibrary) return change(id)
    if (copy) throw isCopyOf(copy.id)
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
        const notes = [copyNote(project.id)]
        if (command === 'project open') {
          checkRevision(ifRevision, session.revision)
          await made(() => session.saved(true))
          return { show: project.id, notes }
        }
        // Otherwise a MattCut that starts now would remove its versions, because it is not stored yet.
        if (!reads) await sessions.lock(project.id)
        const result = await runIn(session, line, port, message.input)
        if (reads) return done(result, line)
        await sessions.adopt(session)
        kept = true
        return await answer({ ...result, notes: [...result.notes, ...notes] })
      } finally {
        if (!kept) {
          session.close()
          sessions.owner.letGo(project.id)
        }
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
