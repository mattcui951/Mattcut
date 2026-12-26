import { Kept, Owner } from './owner'
import type { Session } from './session'

const patience = 30_000
const waiting = 'Waiting for a command to finish…'
type Pages = ConstructorParameters<typeof Owner>

/**
 * The project of the window in the desktop app, which it shares with no command that runs in the hidden page.
 * `say` shows the waiting text, or without one what stood there before.
 */
export class Desk {
  private readonly owner: Owner
  private readonly works = new Set<Promise<unknown>>()
  constructor(private readonly session: Session, private readonly say: (text?: string) => void, channel: Pages[1], locks: Pages[2]) {
    this.owner = new Owner(async (id) => {
      // A project that is only read or deleted here is free right after it.
      await Promise.allSettled(this.works)
      if (this.owner.has(id)) throw new Kept()
    }, channel, locks)
  }
  /** Something goes on that a command has to wait for. */
  get busy() { return this.works.size > 0 }

  private work<T>(act: () => Promise<T>): Promise<T> {
    const job = act(), end = () => this.works.delete(job)
    this.works.add(job)
    job.then(end, end)
    return job
  }
  private isOpen(id: string) { return this.session.ready && this.session.project.id === id }
  private async take(id: string) {
    let waited = false
    try {
      await this.owner.take(id, patience, new Kept('A command is still working on this project. Try again in a moment.', 4), () => {
        waited = true
        this.say(waiting)
      })
    } finally {
      if (waited) this.say()
    }
  }
  private async saved() {
    try {
      await this.session.saved()
    } catch {
      throw new Kept(this.session.trouble?.text)
    }
  }
  /** Reads a saved project that is about to open. With `lose` the changes of the open one are given up. */
  read<T extends { project: { id: string } }>(id: string, restore: (id: string) => Promise<T>, lose = false): Promise<T> {
    return this.work(async () => {
      await this.take(id)
      let keep = this.isOpen(id)
      try {
        if (keep && !lose) await this.saved()
        const draft = await restore(id)
        // One from before an update opens as a copy.
        keep ||= draft.project.id === id
        return draft
      } finally {
        if (!keep) this.owner.letGo(id)
      }
    })
  }
  /** Leaves the open project after its last save, and lets `show` open the other one. When the save fails nothing changes, except with `lose`. */
  open(id: string, show: () => void, lose = false): Promise<void> {
    return this.work(async () => {
      let left = id
      try {
        await this.take(id)
        if (this.session.ready && !lose) await this.saved()
        const old = this.session.project.id
        show()
        left = old
      } finally {
        if (!this.isOpen(left)) this.owner.letGo(left)
      }
    })
  }
  /** Works on a saved project while no command can. */
  own<T>(id: string, act: () => Promise<T>): Promise<T> {
    return this.work(async () => {
      const mine = this.owner.has(id)
      await this.take(id)
      try {
        // What a command changed here was saved before its answer, so nothing may be left behind.
        if (this.isOpen(id)) await this.session.saved().catch(() => {})
        return await act()
      } finally {
        if (!mine) this.owner.letGo(id)
      }
    })
  }
}
