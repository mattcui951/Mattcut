/**
 * Every save writes the media of a project anew, and Chromium removes the old copies about 2 seconds after the last save, or about every 5 seconds.
 * So that commands without a pause cannot fill the disk, a change waits for a pause of `quiet` milliseconds once more than `most` bytes were written without one.
 * It waits `longest` milliseconds at most, because Chromium also removes old copies about every 5 seconds while saves go on, as when a person keeps editing.
 */
const most = 1_000_000_000, quiet = 2500, longest = 6000

/** Counts what is written, for all projects together, because they share the disk. */
export class Pace {
  private sum = 0
  private running = 0
  private ended = -Infinity
  private saved = false
  constructor(private readonly now = () => performance.now(), private readonly later = (act: () => void, time: number): unknown => setTimeout(act, time)) {}

  /** Milliseconds until there was a pause. */
  private get left() { return this.running ? quiet : this.ended + quiet - this.now() }
  /** Does a save that writes so many bytes of media. */
  async save<T>(bytes: number, write: () => Promise<T>): Promise<T> {
    if (this.left <= 0) this.sum = 0
    this.sum += bytes
    this.running++
    try {
      return await write()
    } finally {
      this.running--
      this.ended = this.now()
      this.saved = true
    }
  }
  /** Comes before a change by a command. Says whether it had to wait. Throws when `signal` stops the command. */
  async wait(signal?: AbortSignal): Promise<boolean> {
    const end = this.now() + longest
    let waited = false
    for (; this.sum > most && this.left > 0 && this.now() < end; waited = true)
      await new Promise<void>((done, failed) => {
        signal?.throwIfAborted()
        signal?.addEventListener('abort', () => failed(signal.reason), { once: true })
        this.later(done, Math.min(this.left, end - this.now()))
      })
    if (this.left <= 0 || this.now() >= end) this.sum = 0
    return waited
  }
  /** Says once whether something was saved. */
  take(): boolean {
    const { saved } = this
    this.saved = false
    return saved
  }
}
export const pace = new Pace()
