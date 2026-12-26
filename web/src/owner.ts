/**
 * A project stays with the page that has it. The message says why, unless that page simply has it open.
 * As on the command line, 4 means busy and 5 that the last save failed.
 */
export class Kept extends Error {
  constructor(readonly reason?: string, readonly code: 4 | 5 = 5) {
    super(reason)
  }
}
type Word = { want: string } | { kept: string; reason?: string }
type Channel = Pick<BroadcastChannel, 'postMessage' | 'onmessage'>
type Locks = { request: (name: string, options: LockOptions, held: (lock: unknown) => unknown) => Promise<unknown> }

/** The projects that this page has open. In the desktop app the window and the hidden page of the commands never have the same one. */
export class Owner {
  private readonly held = new Map<string, () => void>()
  private readonly taking = new Map<string, Promise<void>>()
  private readonly refused = new Map<string, (reason: Kept) => void>()
  /** `asked` lets go of a project that another page wants, or throws the error that keeps it here. */
  constructor(private readonly asked: (id: string) => Promise<void>, private readonly channel: Channel, private readonly locks: Locks) {
    channel.onmessage = ({ data }: MessageEvent<Word>) => {
      if ('kept' in data) this.refused.get(data.kept)?.(new Kept(data.reason))
      else void this.answer(data.want)
    }
  }
  has(id: string) { return this.held.has(id) }

  private async answer(id: string) {
    await this.taking.get(id)?.catch(() => {})
    if (!this.has(id)) return
    try {
      await this.asked(id)
    } catch (error) {
      this.channel.postMessage({ kept: id, reason: error instanceof Kept ? error.reason : error instanceof Error ? error.message : String(error) } satisfies Word)
    }
  }
  /** Gets a project for this page. `waiting` is called when another page has it. After `limit` milliseconds this throws `late`. */
  take(id: string, limit: number, late: Error, waiting = () => {}): Promise<void> {
    if (this.has(id)) return Promise.resolve()
    let job = this.taking.get(id)
    if (!job) {
      job = this.request(id, { ifAvailable: true }).then((free) => {
        if (!free) return this.wait(id, limit, late, waiting)
      }).finally(() => this.taking.delete(id))
      this.taking.set(id, job)
    }
    return job
  }
  private async wait(id: string, limit: number, late: Error, waiting: () => void) {
    const stop = new AbortController(), timer = setTimeout(() => stop.abort(late), limit)
    this.refused.set(id, (reason) => stop.abort(reason))
    waiting()
    try {
      const got = this.request(id, { signal: stop.signal })
      this.channel.postMessage({ want: id } satisfies Word)
      await got
    } finally {
      clearTimeout(timer)
      this.refused.delete(id)
    }
  }
  /** Says whether this page has the lock now. It keeps the lock until it lets go. */
  private request(id: string, options: LockOptions) {
    return new Promise<boolean>((done, failed) => {
      this.locks.request('mattcut-project:' + id, options, (lock) => {
        done(!!lock)
        if (lock) return new Promise<void>((letGo) => this.held.set(id, letGo))
      }).catch(failed)
    })
  }
  letGo(id: string) {
    this.held.get(id)?.()
    this.held.delete(id)
  }
}
