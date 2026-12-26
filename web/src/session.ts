import { find, load, perform } from './commands'
import { check, CommandError, type Reading, type Values } from './commands/command'
import { followCompound, opened } from './compounds'
import { timed } from './editing'
import { blank, saveProject, type Project } from './project'
import { currentSequence, withSequenceTime } from './sequences'
import { protect, same, settle } from './tracks'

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
  /** Where the playhead and the selection were, after undo and redo. */
  cursor?: Cursor
  /** The answer of a command that only reads. */
  value?: unknown
  project: { id: string; name: string }
  revision: number
}

const historyLimit = 40
const unsavedStatus = 'Unsaved · check storage'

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
  /** What a person reads after a save that failed. */
  problem = unsavedStatus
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
  private saves = 0
  private last: Promise<unknown> = Promise.resolve()
  private failed = false
  private stored = new Set<string>()
  private retained = new Set<string>()
  constructor(private readonly store: (p: Project, revision: number) => Promise<void> = saveProject) {}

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
  private withPlayhead = () => withSequenceTime(this.project, this.view.cursor().time)
  private save() {
    const save = ++this.saves, { id, upgradedFrom } = this.project
    this.unsaved = false
    this.say('Saving…')
    this.write().then(
      () => {
        this.stored.add(id)
        if (save === this.saves) this.say('Saved locally')
      },
      (error) => {
        if (save === this.saves) this.say(unsavedStatus)
        const full = error instanceof DOMException && error.name === 'QuotaExceededError'
        this.problem = unsavedStatus
        if (full && upgradedFrom && !this.stored.has(id)) {
          this.problem = 'There is not enough free space to keep the original of this project. Your changes are not saved. Free some space, or save the project as a file.'
          this.view.report?.(this.problem)
        }
      },
    )
  }
  private write(): Promise<void> {
    const job = this.store(this.withPlayhead(), this.revision)
    this.last = job
    job.then(() => { if (this.last === job) this.failed = false }, () => { if (this.last === job) this.failed = true })
    return job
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
      await last
      if (last === this.last && !this.saving) return
    } while (true)
  }
  /** Saves the playhead of a project with several timelines once it rests. Returns a function that calls it off. */
  savePlayhead(): (() => void) | undefined {
    if (!this.ready || !this.project.otherSequences?.length) return
    const timer = setTimeout(() => void this.write().catch(() => this.say(unsavedStatus)), 350)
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
    this.unsaved = this.failed = false
    this.last = Promise.resolve()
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
    const command = find(name), checked = check(command, values), { id: asked } = this.project, loading = load(command, checked, reading)
    const loaded = loading && (await loading)
    if (rest) await rest()
    reading.signal?.throwIfAborted()
    if (this.project.id !== asked) throw new CommandError(4, 'Another project was opened meanwhile, so nothing was changed.')
    checkRevision(expected, this.revision)
    const result: Result = { command: name, changed: false, ids: [], notes: [], problems: [], removed: 0, project: this.project, revision: this.revision }
    if (command.history) {
      const step = this.history(command.history === 'undo', origin)
      if (!step) throw new CommandError(1, `Nothing to ${command.history}.`)
      Object.assign(result, step, { changed: true })
    } else if (command.read) result.value = command.read(this.project, this.revision)
    else {
      const before = this.project, { project, follow: _, ...outcome } = perform(before, command, checked, loaded)
      result.changed = !same(before, project, 0)
      if (result.changed && command.unrecorded) this.set(project, origin)
      else if (result.changed) this.commit(before, project, origin, outcome.time ?? this.view.cursor().time)
      Object.assign(result, outcome)
    }
    const { id, name: title } = this.project
    Object.assign(result, { project: { id, name: title }, revision: this.revision })
    done?.(result)
    return result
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
