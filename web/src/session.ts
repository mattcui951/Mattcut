import { find, load, perform } from './commands'
import { check, CommandError, type Moved, type Reading, type Values } from './commands/command'
import { followCompound, opened } from './compounds'
import { timed } from './editing'
import { keepsTrying, MissingFiles, noSpace, noSpaceForOriginal, notSaved } from './not-saved'
import { copiesOf, findCopies, ownFiles, withCopies } from './originals'
import { blank, openVersion, recordOf, saveProject, storedFiles, versions, type Project } from './project'
import { isKnownCopy } from './same-file'
import { currentSequence, withSequenceTime } from './sequences'
import { protect, same, settle } from './tracks'
import { filesOf, noVersion, type Ticket, type Versions, type Why } from './versions'

/** Who made a change: the person at the screen, or a command from outside of it. */
export type Origin = 'person' | 'command'
export type Cursor = { time: number; ids: string[] }
/** What the session asks the interface. */
export type View = {
  /** The playhead and the selection. */
  cursor: () => Cursor
  /** Angle switches of a running playback, which become cuts with an edit of the person. `step` has the cuts alone. */
  cuts?: (previous: Project, next: Project, time: number) => { step: Project; project: Project } | undefined
  report?: (message: string) => void
  /** Files were replaced by their stored copies, also in what the interface keeps of the project. */
  replaced?: (copies: Map<File, File>, withCopies: (p: Project) => Project) => void
}

/** What a command did. */
export type Result = {
  command: string
  changed: boolean
  /** The items made or changed, in order. */
  ids: string[]
  time?: number
  notes: string[]
  problems: string[]
  /** Linked items that went with their shot. */
  removed: number
  /** Linked items that moved with their shot, by start. */
  moved: Moved[]
  /** Where the playhead and the selection were, after undo and redo. */
  cursor?: Cursor
  /** The answer of a command that only reads. */
  value?: unknown
  project: { id: string; name: string }
  revision: number
}

const historyLimit = 40
/** How long to wait before a save is tried again. The last one repeats. */
const pauses = [5000, 15_000, 60_000]
const isFull = (error: unknown) => error instanceof DOMException && error.name === 'QuotaExceededError'

/** The rules that every edit passes. Another timeline that comes to the front is not compared with the one before. */
export function advance(previous: Project, next: Project): { project: Project; removed: number } {
  if (currentSequence(next).id !== currentSequence(previous).id) return { project: timed(next), removed: 0 }
  protect(previous, next)
  const { project, removed } = followCompound(previous, timed(settle(previous, next)))
  return { project: timed(project), removed }
}

export function checkRevision(expected: number | undefined, revision: number) {
  if (expected !== undefined && expected !== revision)
    throw new CommandError(4, `The project is at revision ${revision}, not ${expected}, so nothing was changed.`, 'Read state again.')
}

export type SaveState = 'saved' | 'saving' | 'failed'
/** The open project with its history and its saving. */
export class Session {
  project = blank()
  /** Grows with every change of the project. */
  revision = 0
  /** Who made the last change. */
  origin: Origin = 'person'
  /** A project was opened, so it is saved from now on. */
  ready = false
  status = 'Local project'
  /** What a person reads from a save that failed until one works, and its `reason` alone. `asFile` says that a project file helps. */
  trouble?: { text: string; reason: string; asFile: boolean }
  view: View = { cursor: () => ({ time: 0, ids: [] }) }
  private past: Project[] = []
  private future: Project[] = []
  private readonly cursors = new WeakMap<Project, Cursor>()
  private gesture: 'idle' | 'start' | 'moving' = 'idle'
  /** The number of the change that made a project, and of the last change by a command. */
  private readonly made = new WeakMap<Project, number>()
  private changes = 0
  private commanded = 0
  private readonly listeners = new Set<() => void>()
  private saving = false
  /** Something changed since the last save began. */
  private unsaved = false
  private last: Promise<unknown> = Promise.resolve()
  /** A save goes on. */
  private running = false
  private failed = false
  private stored = new Set<string>()
  /** How often the save failed since the last one that worked, and the timer of the next try. */
  private tries = 0
  private timer?: ReturnType<typeof setTimeout>
  /** The files that were saved with the project, and the stored copies of those that left it, which undo may need. */
  private seen = new Set<File>()
  private held: File[] = []
  private retained = new Set<string>()
  /** `keeper` keeps the states from before changes by commands. */
  constructor(
    private readonly store: (p: Project, revision: number, byCommand: boolean) => Promise<string | void> = saveProject,
    private readonly keeper: Pick<Versions, 'before'> | undefined = store === saveProject ? versions : undefined,
    private readonly files: (id: string) => Promise<File[]> = storedFiles,
  ) {}

  subscribe = (listener: () => void) => {
    this.listeners.add(listener)
    return () => {
      this.listeners.delete(listener)
    }
  }
  private tell() {
    for (const listener of this.listeners) listener()
  }
  get canUndo() { return this.past.length > 0 }
  get canRedo() { return this.future.length > 0 }

  /** The steps of one drag or of one held key are one step to undo. */
  startGesture() { this.gesture = 'start' }
  endGesture() { this.gesture = 'idle' }
  get busy() { return this.gesture !== 'idle' }

  private set(project: Project, origin: Origin, revision = this.revision + 1, save = true) {
    this.project = project
    this.revision = revision
    this.origin = origin
    this.made.set(project, ++this.changes)
    if (origin === 'command') this.commanded = this.changes
    this.tell()
    this.unsaved ||= save
    if (this.saving) return
    this.saving = true
    // The interface moves the playhead right after a change, and the project is saved with it.
    queueMicrotask(() => {
      this.saving = false
      if (this.unsaved) this.save()
      this.freeSources()
    })
  }
  private say(status: string) {
    this.status = status
    this.tell()
  }
  /** Whether the project is stored as it is now, or a save waits or goes on, or the last one failed. */
  get saveState(): SaveState { return this.unsaved || this.running ? 'saving' : this.failed ? 'failed' : 'saved' }
  /** Waits until the state of the saves is as asked. */
  until(asked: (state: SaveState) => boolean): Promise<SaveState> {
    return new Promise((done) => {
      const look = () => {
        if (!asked(this.saveState)) return
        stop()
        done(this.saveState)
      }
      const stop = this.subscribe(look)
      look()
    })
  }
  private withPlayhead = () => withSequenceTime(this.project, this.view.cursor().time)
  private save() {
    this.unsaved = false
    this.say('Saving…')
    this.write()
  }
  private write() {
    clearTimeout(this.timer)
    this.failed = false
    this.running = true
    this.tell()
    const { id } = this.project, job = this.put(id, this.last)
    this.last = job
    job.then((message) => {
      if (message) this.view.report?.(message)
      this.stored.add(id)
      if (this.last !== job) return
      this.running = false
      this.tries = 0
      this.trouble = undefined
      this.say('Saved locally')
    }, (error) => {
      if (this.last !== job) return
      this.running = false
      this.failed = true
      const full = isFull(error), { upgradedFrom } = this.project
      const space = upgradedFrom && !this.stored.has(id) ? noSpaceForOriginal : noSpace
      this.trouble = {
        ...(full ? space : error instanceof MissingFiles ? { text: error.message, reason: error.reason } : keepsTrying),
        asFile: !(error instanceof MissingFiles),
      }
      // Space does not come back by itself.
      if (!full) this.timer = setTimeout(() => this.save(), pauses[Math.min(this.tries++, pauses.length - 1)])
      this.say(notSaved)
    })
  }
  /** Stores the project as it is once its files are looked after. `before` is the save before this one. */
  private async put(id: string, before: Promise<unknown>) {
    for (let again = false; ; again = true) {
      try {
        if (ownFiles(this.project).length) await this.checkFiles()
        for (let left = this.left(); left.length; left = this.left()) await this.hold(left, before)
        if (this.project.id !== id) return
        for (const file of ownFiles(this.project)) this.seen.add(file)
        return await this.store(this.withPlayhead(), this.revision, this.origin === 'command')
      } catch (error) {
        // An original can go while it is being stored.
        if (again || error instanceof MissingFiles || !(await this.checkFiles())) throw error
      }
    }
  }
  /** Tries again at once after a save that failed. */
  retry() {
    if (this.failed) this.save()
  }
  /** The files of the project and its history. */
  private get known() { return [...this.seen, ...[this.project, ...this.past, ...this.future].flatMap(filesOf)] }
  /** The files that left the project since they were saved. */
  private left() {
    if (!this.seen.size) return []
    const now = new Set(ownFiles(this.project))
    return [...this.seen].filter((file) => !now.has(file))
  }
  /** Keeps the stored copies of files before a save without them, because undo can bring them back. */
  private async hold(left: File[], before: Promise<unknown>) {
    const { id } = this.project, fresh = left.filter((file) => !this.held.some((copy) => isKnownCopy(file, copy)))
    if (fresh.length) {
      await before.catch(() => {})
      const stored = await this.files(id)
      if (this.project.id === id) this.held.push(...fresh.flatMap((file) => copiesOf(file, this.known, stored)))
    }
    // Not before, or a later save would not wait for this, and nobody would look again after an error.
    for (const file of left) this.seen.delete(file)
  }
  /**
   * Puts the stored copy in the place of every file that cannot be read any more, which is no edit, and says whether there was one.
   * Throws `MissingFiles` when the project has a file without a copy.
   */
  async checkFiles(): Promise<boolean> {
    const { id } = this.project
    const { copies, missing } = await findCopies(ownFiles(this.project), this.known, async () => [...this.held, ...(await this.files(id))])
    if (this.project.id !== id) return false
    if (copies.size) this.replace(copies)
    const now = new Set(ownFiles(this.project)), gone = missing.filter((file) => now.has(file))
    if (gone.length) throw new MissingFiles(gone)
    return copies.size > 0
  }
  private replace(copies: Map<File, File>) {
    const addresses = new Map<string, string>()
    const change = (p: Project) => {
      const next = withCopies(p, copies, addresses)
      if (next === p) return p
      this.made.set(next, this.made.get(p) ?? 0)
      const cursor = this.cursors.get(p)
      if (cursor) this.cursors.set(next, cursor)
      return next
    }
    this.project = change(this.project)
    this.past = this.past.map(change)
    this.future = this.future.map(change)
    this.seen = new Set([...this.seen].map((file) => copies.get(file) ?? file))
    this.view.replaced?.(copies, change)
    this.tell()
    this.freeSources()
  }
  /** Waits until the project is stored as it is now, and tries again after a save that failed. With `always` an unchanged project is stored too. Throws the error of the save. */
  async saved(always = false): Promise<void> {
    do {
      // Lets a change that was just made begin its save.
      await undefined
      if ((always || this.failed) && !this.unsaved) {
        always = this.failed = false
        this.save()
      }
      const { last } = this
      try {
        await last
      } catch (error) {
        throw isFull(error) ? Error(this.trouble?.text ?? noSpace.text) : error
      }
      if (last === this.last && !this.saving) return
    } while (true)
  }
  /** Saves the playhead of a project with several timelines once it rests. Returns a function that calls it off. */
  savePlayhead(): (() => void) | undefined {
    if (!this.ready || !this.project.otherSequences?.length) return
    const timer = setTimeout(() => this.write(), 350)
    return () => clearTimeout(timer)
  }
  /** Frees the files that neither the project nor its history uses. */
  private freeSources() {
    const live = new Set([this.project, ...this.past, ...this.future].flatMap(({ clips }) => clips.map(({ url }) => url)))
    for (const url of this.retained) if (url.startsWith('blob:') && !live.has(url)) URL.revokeObjectURL(url)
    this.retained = live
  }

  private clear() {
    this.past = []
    this.future = []
    this.unsaved = this.running = this.failed = false
    this.last = Promise.resolve()
    clearTimeout(this.timer)
    this.tries = 0
    this.trouble = undefined
    this.seen.clear()
    this.held = []
  }
  /** Without `save` the stored project stays as it is until the first change. */
  open(project: Project, revision = 0, save = true) {
    this.clear()
    this.ready = true
    this.set(opened(project), 'person', revision, save)
  }
  /** Lets go of the project and its files. */
  close() {
    this.clear()
    this.ready = false
    this.project = blank()
    this.freeSources()
  }
  /** Refuses an edit that was made from a project without the change of a command since. */
  private check(base: Project) {
    if (base !== this.project && (this.made.get(base) ?? 0) < this.commanded) throw Error('A command changed the project. Try again.')
  }
  /** An edit made from the project `base`. */
  edit(base: Project, next: Project, time = this.view.cursor().time) {
    this.check(base)
    const done = advance(base, next)
    this.commit(base, done.project, 'person', time)
    return done
  }
  /** Makes a step to undo from a project that passed the rules. */
  private commit(base: Project, project: Project, origin: Origin, time: number) {
    if (currentSequence(project).id !== currentSequence(base).id) this.gesture = 'idle'
    const cuts = origin === 'person' ? this.view.cuts?.(base, project, time) : undefined
    if (this.gesture !== 'moving' || origin === 'command') {
      this.cursors.set(base, this.view.cursor())
      this.past = [...this.past, base, ...(cuts ? [cuts.step] : [])].slice(-historyLimit)
    }
    this.interrupt(origin)
    this.future = []
    this.set(cuts?.project ?? project, origin)
  }
  /** A command is a step of its own. What a drag does after it becomes another one. */
  private interrupt(origin: Origin) {
    if (origin === 'command') this.gesture = this.busy ? 'start' : 'idle'
    else if (this.gesture === 'start') this.gesture = 'moving'
  }
  /** An edit that leaves playback, playhead and drags alone, for keys that work during playback. */
  mark(base: Project, next: Project) {
    this.check(base)
    this.past = [...this.past, base].slice(-historyLimit)
    this.future = []
    this.set(next, 'person')
  }
  /**
   * Runs a command. Without files to read the change is there when this returns, before the promise is done.
   * `done` gets the result at once, so that the interface shows the change and what follows from it together.
   * `rest` is waited for after the files are read, and `expected` is the revision that the project must have then.
   * `read` gets files by their paths, and `signal` stops the command as long as nothing is changed.
   */
  async run(name: string, values: Values = {}, origin: Origin = 'person', done?: (result: Result) => void, { rest, expected, ...reading }: { rest?: () => Promise<void>; expected?: number } & Reading = {}): Promise<Result> {
    const command = find(name), checked = check(command, values), { id: asked } = this.project, loading = load(command, checked, { ...reading, project: this.project })
    const loaded = loading && (await loading)
    const result: Result = { command: name, changed: false, ids: [], notes: [], problems: [], removed: 0, moved: [], project: this.project, revision: this.revision }
    await this.guarded({ origin, rest, expected, asked, signal: reading.signal }, () => {
      if (command.history) {
        const undo = command.history === 'undo', next = (undo ? this.past : this.future).at(-1)
        if (!next) throw new CommandError(1, `Nothing to ${command.history}.`)
        return { next, act: () => Object.assign(result, this.history(undo, origin), { changed: true }) }
      }
      if (command.read) return { act: () => { result.value = command.read!(this.project, this.revision) } }
      const before = this.project, { project, follow: _, ...outcome } = perform(before, command, checked, loaded), changed = !same(before, project, 0)
      return {
        next: changed ? project : undefined,
        act: () => {
          if (changed && command.unrecorded) this.set(project, origin)
          else if (changed) this.commit(before, project, origin, outcome.time ?? this.view.cursor().time)
          Object.assign(result, outcome, { changed })
        },
      }
    }, () => {
      const { id, name: title } = this.project
      Object.assign(result, { project: { id, name: title }, revision: this.revision })
      done?.(result)
    })
    return result
  }
  /** Puts a version back as one step to undo. Returns the id of the version that keeps the state before it. */
  async restore(wanted: string, origin: Origin = 'person', { rest, expected, signal }: { rest?: () => Promise<void>; expected?: number; signal?: AbortSignal } = {}) {
    const { id: asked } = this.project, { version, project: found } = await openVersion(asked, wanted)
    try {
      return await this.guarded({ origin, rest, expected, asked, signal, restored: version }, () => {
        const before = this.project, { id, name, upgradedFrom } = before, next = { ...found, id, name, upgradedFrom }
        return { next, act: () => this.commit(before, next, origin, currentSequence(next).playhead) }
      })
    } catch (error) {
      for (const { url } of found.clips) if (url.startsWith('blob:')) URL.revokeObjectURL(url)
      throw error
    }
  }
  /**
   * Makes a change, after the version that it needs. When the project changes while that is stored, everything begins again.
   * `plan` says what will change, and `act` changes it at once. Returns the id of a new version.
   */
  private async guarded(
    { origin, rest, expected, asked, signal, restored }: { origin: Origin; rest?: () => Promise<void>; expected?: number; asked: string; signal?: AbortSignal; restored?: string },
    plan: () => { next?: Project; act: () => void },
    done = () => {},
  ): Promise<string | undefined> {
    let ticket: Ticket | undefined, base: Project | undefined, planned: ReturnType<typeof plan> | undefined, again = false
    try {
      while (true) {
        if (rest) await rest()
        signal?.throwIfAborted()
        if (this.project.id !== asked) throw new CommandError(4, 'Another project was opened meanwhile, so nothing was changed.')
        checkRevision(expected, this.revision)
        if (!ticket || base !== this.project) {
          // A change by a person is made at once, so nothing is awaited without need.
          if (ticket) await ticket.back()
          ticket = undefined
          // It can have changed while the version was taken back.
          if (base && base !== this.project) {
            base = undefined
            again = false
            continue
          }
          base = this.project
          planned = plan()
          if (planned.next && this.keeper && (origin === 'command' || restored)) {
            const got = await this.keep(planned.next, restored ? 'restore' : 'command', again, restored)
            if (got !== 'again') ticket = got
            else if (again && base === this.project) throw noVersion(Error(keepsTrying.text))
            again = got === 'again'
            continue
          }
        }
        planned!.act()
        break
      }
    } catch (error) {
      await ticket?.back()
      throw error
    }
    done()
    return ticket?.made
  }
  /** Stores what has to stay of the project before it becomes `next`. */
  private async keep(next: Project, why: Why, always: boolean, from?: string): Promise<Ticket | 'again'> {
    try {
      // A version reads the files too, also when nothing has to be saved. The save and the version say what is wrong.
      await this.checkFiles().catch(() => {})
      await this.saved(always)
    } catch (error) {
      throw noVersion(error)
    }
    return this.keeper!.before({ present: recordOf(this.project, this.revision), next: filesOf(recordOf(next, 0)), why, from })
  }
  /** Goes one step back or on. Returns where the playhead and the selection were, or nothing without a step. */
  history(undo: boolean, origin: Origin = 'person'): { cursor?: Cursor } | undefined {
    const [source, goal] = undo ? [this.past, this.future] : [this.future, this.past], next = source.pop()
    if (!next) return
    const { project } = this
    if (currentSequence(next).id !== currentSequence(project).id) this.gesture = 'idle'
    if (origin === 'command') this.interrupt(origin)
    this.cursors.set(project, this.view.cursor())
    goal.push(project)
    // Renaming is not an edit, so undo and redo keep the current name.
    this.set({ ...next, name: project.name }, origin)
    return { cursor: this.cursors.get(next) }
  }
  /** Leaves one project to redo, which was never open. */
  offer(project: Project) {
    this.future = [project]
    this.tell()
  }
  /** Renames the project. This is not a step to undo. */
  rename(name: string, origin: Origin = 'person') {
    this.set({ ...this.project, name }, origin)
  }
}
