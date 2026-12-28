import type { Owner } from '../owner'
import type { Project } from '../project'
import { currentSequence, restAt } from '../sequences'
import { Session } from '../session'
import { busy, made } from './answering'
import { CommandError } from './command'

/** Opening and saving, as project.ts does it. */
export type Store = Pick<typeof import('../project'), 'projects' | 'restore' | 'saveProject' | 'deleteProject' | 'undelete' | 'removeForGood' | 'duplicateProject' | 'versions'>

const keep = 3
const patience = 5000

/** The projects that commands have open without a window. They stay open, so that undo works between commands. */
export class Sessions {
  /** The one used last is the last one. */
  private readonly open = new Map<string, Session>()
  private readonly turns = new Map<string, Promise<unknown>>()
  readonly owner: Owner
  /** `inFolder` says whether a drafts folder is connected, which only the window writes to. */
  constructor(readonly store: Store, own: (asked: (id: string) => Promise<void>) => Owner, readonly inFolder: () => Promise<boolean>) {
    this.owner = own((id) => this.inTurn(id, () => this.close(id)))
  }

  /** Works on one project happen one after another. */
  private inTurn<T>(id: string, work: () => Promise<T>): Promise<T> {
    const job = (this.turns.get(id) ?? Promise.resolve()).catch(() => {}).then(work)
    this.turns.set(id, job)
    const end = () => {
      if (this.turns.get(id) === job) this.turns.delete(id)
    }
    job.then(end, end)
    return job
  }
  /** The work of a command on one project, after those that came before. */
  async use<T>(id: string, work: () => Promise<T>): Promise<T> {
    try {
      return await this.inTurn(id, work)
    } finally {
      const idle = [...this.open.keys()].filter((one) => !this.turns.has(one))
      // One that cannot be saved stays open, and with it its change.
      for (const old of idle.slice(0, Math.max(0, this.open.size - keep))) void this.inTurn(old, () => this.close(old)).catch(() => {})
    }
  }
  has(id: string) { return this.open.has(id) }
  /** The lock for a project. Throws `Kept` when the window has it open. */
  lock(id: string) { return this.owner.take(id, patience, busy()) }
  /** The session of a project, in its turn. Opening it changes nothing in its record. */
  async get(id: string): Promise<Session> {
    const known = this.open.get(id)
    if (known) {
      this.open.delete(id)
      this.open.set(id, known)
      return known
    }
    await this.lock(id)
    try {
      // The window can have deleted it until now.
      if (!(await this.store.projects()).some((one) => one.id === id && !one.deleted)) throw new CommandError(3, `There is no project "${id}".`, 'Use mattcut projects to see them.')
      const { project, revision } = await this.store.restore(id), session = this.make(project, revision)
      this.open.set(id, session)
      return session
    } catch (error) {
      this.owner.letGo(id)
      throw error
    }
  }
  make(project: Project, revision: number): Session {
    const session = new Session(this.store.saveProject, this.store.versions)
    // Nobody moves the playhead here, so it stays where the project has it.
    session.view = { cursor: () => ({ time: restAt(session.project, currentSequence(session.project).playhead), ids: [] }) }
    session.open(project, revision, false)
    return session
  }
  /** Stores a new project and keeps its session. */
  async adopt(session: Session) {
    const { id } = session.project
    await this.lock(id)
    try {
      await made(() => session.saved(true))
      this.open.set(id, session)
    } catch (error) {
      // Otherwise it would try again later and make the project after all.
      session.close()
      this.owner.letGo(id)
      throw error
    }
  }
  /** Saves and leaves a project, in its turn. When it cannot be saved it stays here. */
  async close(id: string) {
    const session = this.open.get(id)
    if (session) {
      await session.saved()
      this.open.delete(id)
      session.close()
    }
    this.owner.letGo(id)
  }
}
