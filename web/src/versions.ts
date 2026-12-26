// Earlier states of a project, as it was before commands changed it.
import { CommandError, findId, reasonOf } from './commands/command'
import { fileKey } from './file-key'
import { pace } from './pace'
import { isKnownCopy, isSame, link } from './same-file'

export type Why = 'command' | 'restore'
/** Stands in a version where the saved project has a file. */
type Ref = { key: string; name: string; type: string; lastModified: number }
type Files<T> = { clips: { file?: T }[]; song: { file?: T } | null; audio?: { file?: T }[]; otherSequences?: { timeline: Omit<Files<T>, 'clips' | 'otherSequences'> }[] }
/** A project as project.ts saves it, or packed into one piece where the browser stores no files. */
export type SavedProject = { id: string; updated: number; revision?: number; duration?: number } & (Files<File> | { packed: ArrayBuffer })
type VersionRecord = {
  id: string; project: string; time: number; revision: number; why: Why
  /** The revision of the last change by a command. */
  last?: number
  /** The version that was restored when this one was made. */
  from?: string
  duration: number
  record: { packed: ArrayBuffer } | Files<Ref>
}
/** Says which projects have lost a file that their versions still need. `stamps` has one for each project, by its id. It changes when that project is about to lose the file, and begins with the project and the revision of its record, but not with the time, which a copy of a project changes too. */
type Note = { key: string; projects: string[]; contentId: string; stamps: Record<string, string> }
/** The note together with the contents, which have a store of their own because every put would write them again. */
type Kept = Note & { content: Blob }
export type Version = Pick<VersionRecord, 'id' | 'time' | 'why'> & { length: number }

const day = 24 * 60 * 60 * 1000
const most = 3
const full = (error: unknown) => error instanceof DOMException && error.name === 'QuotaExceededError'
export const noVersion = (error: unknown) => new CommandError(5, 'No version could be saved before the change, so nothing was changed. ' + reasonOf(error))
const noRoom = () => new CommandError(5, 'There is not enough free space to keep the earlier version, so nothing was changed.')
const noFiles = (error: unknown) => new CommandError(5, 'The files of an earlier version could not be kept, so nothing was changed. ' + reasonOf(error))
const uid = () => crypto.randomUUID()

/** A copy of the project in which every file is replaced, always in the same order. */
export function replaceFiles<T, U>(p: Files<T>, by: (file: T) => U): Files<U> {
  const swap = <I extends { file?: T }>(item: I) => (item.file ? { ...item, file: by(item.file) } : item) as Omit<I, 'file'> & { file?: U }
  const timeline = (one: Omit<Files<T>, 'clips' | 'otherSequences'>) => ({ ...one, song: one.song && swap(one.song), ...(one.audio && { audio: one.audio.map(swap) }) })
  const { clips, otherSequences } = p
  return { ...p, ...timeline(p), clips: clips.map(swap), ...(otherSequences && { otherSequences: otherSequences.map((one) => ({ ...one, timeline: timeline(one.timeline) })) }) } as Files<U>
}
function listFiles<T>(p: Files<T> | { packed: ArrayBuffer }): T[] {
  const list: T[] = []
  if (!('packed' in p)) replaceFiles(p, (file) => void list.push(file))
  return list
}
export const filesOf = (p: Files<File> | { packed: ArrayBuffer }): File[] => listFiles(p)
const keysOf = (versions: VersionRecord[]) => new Set(versions.flatMap(({ record }) => listFiles(record)).map(({ key }) => key))
const baseOf = (key: string) => key.split('#')[0]
const leaving = ({ id, revision = 0 }: SavedProject) => `${id} ${revision} `
const startOf = ({ size, lastModified }: File) => `${size}-${lastModified}-`
/** For a file that cannot be read. */
const mayBe = (key: string, file: File) => key.startsWith(startOf(file))
const numbered = (base: string, number: number) => (number > 1 ? `${base}#${number}` : base)

const ask = <T>(request: IDBRequest<T>) => new Promise<T>((done, failed) => {
  request.onsuccess = () => done(request.result)
  request.onerror = () => failed(request.error)
})
let opening: Promise<IDBDatabase> | undefined
/** Its own database, so that an older MattCut still opens the one with the projects. */
function database() {
  opening ??= new Promise<IDBDatabase>((resolve, reject) => {
    const request = indexedDB.open('mattcut-versions', 1)
    request.onupgradeneeded = () => {
      request.result.createObjectStore('versions', { keyPath: 'id' }).createIndex('project', 'project')
      request.result.createObjectStore('kept', { keyPath: 'key' })
      request.result.createObjectStore('files', { keyPath: 'key' })
    }
    request.onsuccess = () => resolve(request.result)
    request.onerror = () => reject(request.error)
  }).catch((error) => {
    opening = undefined
    throw error
  })
  return opening
}
type Stores = { versions: IDBObjectStore; kept: IDBObjectStore; files: IDBObjectStore }
/** Everything in `work` is stored, or nothing of it. It waits for nothing but its requests. */
async function transact<T>(mode: IDBTransactionMode, work: (stores: Stores) => Promise<T>): Promise<T> {
  const tx = (await database()).transaction(['versions', 'kept', 'files'], mode)
  const ended = new Promise<void>((done, failed) => {
    tx.oncomplete = () => done()
    tx.onabort = () => failed(tx.error ?? Error('The versions could not be stored.'))
  })
  let value: T
  try {
    value = await work({ versions: tx.objectStore('versions'), kept: tx.objectStore('kept'), files: tx.objectStore('files') })
  } catch (error) {
    try {
      tx.abort()
    } catch {
      // It has ended already.
    }
    await ended.catch(() => {})
    throw tx.error ?? error
  }
  await ended
  return value
}
const versionsIn = async ({ versions }: Stores, project: string) =>
  ((await ask(versions.index('project').getAll(project))) as VersionRecord[]).sort((a, b) => b.time - a.time)
/** An older note has one stamp for all projects. It belongs to the one whose id it begins with, and the others have none. The time in it goes. */
function current(note: Note | (Omit<Note, 'stamps'> & { stamp: string })): Note {
  if (!('stamp' in note)) return note
  const { stamp, ...more } = note, owner = note.projects.find((id) => stamp.startsWith(id + ' '))
  return { ...more, stamps: owner ? { [owner]: `${owner} ${stamp.slice(owner.length + 1).split(' ').slice(-2).join(' ')}` } : {} }
}
async function noteOf(kept: IDBObjectStore, key: string) {
  const note = await ask(kept.get(key))
  return note && current(note)
}
const notesIn = async (kept: IDBObjectStore) => (await ask(kept.getAll())).map(current)
/** What a project knows of a kept file. While it stays the same, a plan for the project holds. */
const claimOf = (note: Note | undefined, project: string) => note && [note.contentId, note.projects.includes(project), note.stamps[project]].join()
async function read({ kept, files }: Stores, key: string): Promise<Kept | undefined> {
  const note = await noteOf(kept, key), file = (await ask(files.get(key))) as Pick<Kept, 'content'> | undefined
  return note && file && { ...note, content: file.content }
}
const keptIn = (kept: Map<string, Kept>, project: string, key: string) => {
  const found = kept.get(key)
  return found?.projects.includes(project) ? found : undefined
}
/** Lets go of the files that no version of a project needs any more. */
async function prune(stores: Stores, project: string, versions: VersionRecord[]) {
  const needed = keysOf(versions)
  for (const one of await notesIn(stores.kept)) if (one.projects.includes(project) && !needed.has(one.key)) release(stores, one, project)
}
function release({ kept, files }: Stores, one: Note, project: string) {
  const projects = one.projects.filter((id) => id !== project), { [project]: _, ...stamps } = one.stamps
  if (projects.length) return void kept.put({ ...one, projects, stamps })
  kept.delete(one.key)
  files.delete(one.key)
}
/** Removes the versions that are too many or too old. One that was just restored stays as a fourth one. Returns those that stay. */
function trim({ versions }: Stores, list: VersionRecord[], starting: boolean) {
  const restored = list[0]?.from, stay = list.filter(({ id, time }, index) => {
    const spared = id === restored, young = Date.now() - time <= 30 * day
    return (index < most || spared) && (young || (spared && !starting))
  })
  for (const { id } of list) if (!stay.some((one) => one.id === id)) versions.delete(id)
  return stay
}

/** The files of the saved project: as they are stored, and the same ones as the page has them. */
type Present = { record?: SavedProject; stored: File[]; open: File[] }
/** What has to be stored together before a project changes. */
type Change = {
  made?: VersionRecord
  /** Files to keep. `key` is the one that the versions have now, and `at` the one that they get. `earlier` says that a version before this one needs it. */
  keep: { key: string; at: string; content: Blob; earlier: boolean }[]
  /** Kept files that the project may seem to have until its next save. */
  rely: string[]
  /** Keys of files that go and cannot be read. */
  unread: Map<string, unknown>
  /** How the stamps begin: with the record that the project has now. */
  leaving: string
  /** What the project knew of the files under the keys above. */
  seen: Map<string, string | undefined>
}
export type Request = {
  /** The present project as it is saved, or would be saved. */
  present: SavedProject & { revision: number }
  /** The files after the change. */
  next: File[]
  why: Why
  /** The version that is about to be restored. */
  from?: string
}
/** `made` is the id of a new version. `back` takes everything back when the change is not made after all. */
export type Ticket = { made?: string; back: () => Promise<void> }

/** The versions of all projects. `read` gives a project as it is saved. */
export class Versions {
  /** What this page saved or opened last. Whoever works with a project holds its files, and nobody else needs to. */
  private readonly known = new Map<string, { updated: number; files: WeakRef<File>[] }>()
  private readonly checks = new Map<string, { stop: AbortController; job: Promise<void> }>()
  /** The browser keeps the space of a removed file as long as the page holds it. */
  private readonly contents = new Map<string, WeakRef<Blob>>()
  private readonly turns = new Map<string, Promise<unknown>>()
  constructor(private readonly read: (id: string) => Promise<SavedProject | undefined>) {}

  /** Tells which files of the page the saved project has, so that they need not be read. */
  remember(id: string, updated: number, files: File[]) {
    const known = this.known.get(id)
    // Another reading of the same record.
    if (known?.updated === updated && known.files.length === files.length) files.forEach((file, i) => {
      const twin = known.files[i].deref()
      if (twin) link(file, twin)
    })
    this.known.set(id, { updated, files: files.map((file) => new WeakRef(file)) })
  }
  /** The record got another time and nothing else. */
  touched(id: string, before: number, updated: number) {
    const known = this.known.get(id)
    if (known?.updated === before) known.updated = updated
  }

  /** Saving a project and keeping its files happen one after another. */
  private inTurn<T>(id: string, work: () => Promise<T>): Promise<T> {
    const job = (this.turns.get(id) ?? Promise.resolve()).catch(() => {}).then(work)
    this.turns.set(id, job)
    const end = () => {
      if (this.turns.get(id) === job) this.turns.delete(id)
    }
    job.then(end, end)
    return job
  }
  private async present(id: string): Promise<Present | undefined> {
    const record = await this.read(id)
    if (!record) return undefined
    const stored = filesOf(record), known = this.known.get(id)
    const open = known?.updated === record.updated && known.files.length === stored.length ? stored.map((file, i) => known.files[i].deref() ?? file) : stored
    stored.forEach((file, i) => link(file, open[i]))
    return { record, stored, open }
  }
  /** The versions of a project, newest first, and the files that are kept under their keys. */
  private look(project: string, more: Iterable<string> = []) {
    return transact('readonly', async (stores) => {
      const versions = await versionsIn(stores, project), kept = new Map<string, Kept>()
      for (const key of new Set([...keysOf(versions), ...more])) {
        const found = await read(stores, key)
        if (found) kept.set(key, this.met(found))
      }
      return { versions, kept }
    })
  }
  /** Two readings of a kept file are the same file. */
  private met(one: Kept) {
    const first = this.contents.get(one.contentId)?.deref()
    if (first) link(one.content, first)
    else {
      for (const [id, content] of this.contents) if (!content.deref()) this.contents.delete(id)
      this.contents.set(one.contentId, new WeakRef(one.content))
    }
    return one
  }
  /** The files by the start of their key, and those that cannot be read. */
  private async byBase(files: File[], twins = files) {
    const found = new Map<string, File[]>(), unread = new Map<File, unknown>()
    const keys = await Promise.all(files.map((file, i) => fileKey(twins[i]).catch(() => fileKey(file)).catch((error) => void unread.set(file, error))))
    files.forEach((file, i) => {
      if (keys[i] === undefined) return
      const base = startOf(file) + keys[i]
      found.set(base, [...(found.get(base) ?? []), file])
    })
    return { found, unread }
  }
  /** One file of each content. */
  private async different(files: File[]) {
    const found: File[] = []
    for (const file of files) {
      let known = false
      for (const one of found) known ||= await isSame(file, one)
      if (!known) found.push(file)
    }
    return found
  }

  /** What has to be stored so that every version keeps its files, both before and after the project gets the files `next`. */
  private async plan(id: string, present: Present | undefined, next: File[], request?: Request): Promise<Change> {
    const { versions, kept } = await this.look(id), refs = keysOf(versions)
    const here = present ?? { stored: [], open: [] }
    const change: Change = { keep: [], rely: [], unread: new Map(), leaving: present?.record ? leaving(present.record) : id + ' ', seen: new Map() }, earlier = new Set(refs)
    if (!versions.length && !request) return change
    const { found: now, unread } = await this.byBase(here.stored, here.open), { found: later } = await this.byBase(next)
    const isKept = (key: string) => !!keptIn(kept, id, key)
    const all = (base: string) => [...refs].filter((key) => baseOf(key) === base)
    /** Contents that the project cannot give back later. */
    const twofold = new Map<string, File>()
    if (request) {
      const names = new Map<File, string>()
      for (const [base, files] of now) {
        const contents = await this.different(files)
        for (const content of contents) {
          let key = contents.length === 1 ? all(base).find((one) => !isKept(one)) : undefined
          for (const one of all(base)) if (!key && isKept(one) && (await isSame(content, kept.get(one)!.content))) key = one
          if (!key) {
            let number = 1
            while (refs.has(numbered(base, number))) number++
            key = numbered(base, number)
            if (contents.length > 1) twofold.set(key, content)
          }
          refs.add(key)
          for (const file of files) if (isKnownCopy(file, content)) names.set(file, key)
        }
      }
      const { present: saved, why, from } = request, source = present?.record ?? saved
      const record = 'packed' in source ? { packed: source.packed } : replaceFiles(source, (file) => {
        const key = names.get(file), { name, type, lastModified } = file
        if (!key) throw unread.get(file)
        return { key, name, type, lastModified }
      })
      change.made = {
        id: uid(), project: id, time: Math.max(Date.now(), (versions[0]?.time ?? 0) + 1), revision: saved.revision, why, ...(from && { from }), duration: saved.duration ?? 0, record,
      }
    }
    for (const base of new Set([...refs].map(baseOf))) {
      const stored = now.get(base) ?? [], after = later.get(base) ?? []
      if (!stored.length) continue
      const [first, ...others] = await this.different(stored)
      let stays = !others.length && after.length > 0
      for (const file of after) stays &&= await isSame(file, first)
      if (stays) continue
      for (const key of all(base)) {
        if (isKept(key)) change.rely.push(key)
        else if (twofold.has(key) || !others.length) change.keep.push({ key, at: key, content: twofold.get(key) ?? first, earlier: earlier.has(key) })
      }
    }
    // Without its key nobody knows which version needs it, so all that may do.
    for (const [file, error] of unread) {
      if (next.some((one) => isKnownCopy(one, file))) continue
      for (const key of refs) if (!isKept(key) && mayBe(key, file) && !now.has(baseOf(key))) change.unread.set(key, error)
    }
    // Another project can have kept a different file under the same key.
    for (const one of change.keep) {
      const base = baseOf(one.key)
      for (let number = 0; ; number++) {
        const at = number ? numbered(base, number) : one.key
        if (at !== one.key && refs.has(at)) continue
        const { kept: found } = await this.look(id, [at]), other = found.get(at)
        change.seen.set(at, claimOf(other, id))
        if (other && !(await isSame(one.content, other.content))) continue
        one.at = at
        refs.add(at)
        break
      }
    }
    for (const key of change.rely) change.seen.set(key, claimOf(kept.get(key), id))
    return change
  }
  /** Says no when something else was stored meanwhile. */
  private apply(id: string, { made, keep, rely, seen, leaving }: Change) {
    const stamped = (one?: Note) => ({ ...one?.stamps, [id]: leaving + uid() })
    return pace.save(keep.reduce((sum, { content }) => sum + content.size, 0), () => transact('readwrite', async (stores) => {
      const found = new Map<string, Note>()
      for (const [key, claim] of seen) {
        const one = await read(stores, key)
        if (claimOf(one, id) !== claim) return false
        if (!one) continue
        const { content: _, ...note } = one
        found.set(key, note)
      }
      const moved = new Map(keep.filter(({ key, at }) => key !== at).map(({ key, at }) => [key, at]))
      const renamed = <T extends VersionRecord>(version: T): T => 'packed' in version.record || !moved.size ? version
        : { ...version, record: replaceFiles(version.record, (ref) => ({ ...ref, key: moved.get(ref.key) ?? ref.key })) }
      if (moved.size) for (const one of await versionsIn(stores, id)) stores.versions.put(renamed(one))
      if (made) stores.versions.put(renamed(made))
      for (const { at, content } of keep) {
        const one = found.get(at)
        if (!one) stores.files.put({ key: at, content })
        stores.kept.put({ key: at, projects: [...new Set([...(one?.projects ?? []), id])], contentId: one?.contentId ?? uid(), stamps: stamped(one) } satisfies Note)
      }
      for (const key of rely) stores.kept.put({ ...found.get(key), stamps: stamped(found.get(key)) })
      return true
    }))
  }
  private async store(id: string, plan: () => Promise<Change>): Promise<Change> {
    for (;;) {
      const change = await plan()
      if (!change.made && !change.keep.length && !change.rely.length) return change
      if (await this.apply(id, change)) return change
    }
  }

  /** Says that every file of a version is still there. */
  private complete({ record }: VersionRecord, project: string, kept: Map<string, Kept>, { found, unread }: { found: Map<string, File[]>; unread: Map<File, unknown> }) {
    return listFiles(record).every(({ key }) => keptIn(kept, project, key) || found.has(baseOf(key)) || [...unread.keys()].some((file) => mayBe(key, file)))
  }
  /**
   * Comes before a change by a command and before every restore. Makes a version when one is due, and keeps the files that the change drops.
   * Says `again` when another state of the project is saved. When this throws, nothing was stored.
   */
  before = (request: Request) => this.inTurn(request.present.id, async (): Promise<Ticket | 'again'> => {
    const { present: { id, revision }, next, why, from } = request
    let change: Change | undefined
    try {
      const { versions: [newest], kept } = await this.look(id), present = await this.present(id)
      // A copy of a project from before an update is not saved yet.
      const files = present ?? { stored: filesOf(request.present), open: filesOf(request.present) }
      const due = why === 'restore' || !newest || newest.last !== revision || Date.now() - newest.time >= day || !this.complete(newest, id, kept, await this.byBase(files.stored, files.open))
      if (due && present && (present.record!.revision ?? 0) !== revision) return 'again'
      change = await this.store(id, async () => {
        change = await this.plan(id, files, next, due ? request : undefined)
        for (const [, error] of change.unread) throw error
        return change
      })
      if (from && !(await this.look(id)).versions.some((one) => one.id === from)) {
        await this.drop(id, change.made!.id)
        throw notFound(from)
      }
    } catch (error) {
      if (error instanceof CommandError) throw error
      if (full(error) && change?.keep.length) throw noRoom()
      throw change?.unread.size || change?.keep.some(({ earlier }) => earlier) ? noFiles(error) : noVersion(error)
    }
    const { made } = change
    return { made: made?.id, back: async () => { if (made) await this.drop(id, made.id).catch(() => {}) } }
  })
  private drop(id: string, version: string) {
    return transact('readwrite', async (stores) => {
      stores.versions.delete(version)
      await prune(stores, id, (await versionsIn(stores, id)).filter((one) => one.id !== version))
    })
  }

  /** Keeps the files that a save drops. `lost` has those that cannot be kept, and why. */
  private async keepLeaving(id: string, next: File[]) {
    const lost = new Map<string, unknown>(), kept: string[] = []
    if (!(await this.look(id)).versions.length) return { lost, kept }
    const present = await this.present(id), plan = () => this.plan(id, present, next)
    const note = ({ keep, unread }: Change) => {
      kept.push(...keep.map(({ at }) => at))
      for (const [key, error] of unread) lost.set(key, error)
    }
    try {
      note(await this.store(id, plan))
    } catch {
      for (const { key } of (await plan()).keep) {
        try {
          note(await this.store(id, async () => {
            const change = await plan()
            return { ...change, keep: change.keep.filter((one) => one.key === key) }
          }))
        } catch (error) {
          lost.set(key, error)
        }
      }
    }
    return { lost, kept }
  }
  /**
   * Stores a project with `put`, and keeps the files that it drops. The work of a person goes first: when a file cannot be kept, the versions that need it go.
   * Returns what a person should know.
   */
  save(record: SavedProject, byCommand: boolean, put: () => Promise<void>): Promise<string | undefined> {
    const { id } = record, files = filesOf(record)
    return this.inTurn(id, async () => {
      const { lost, kept } = await this.keepLeaving(id, files).catch(() => ({ lost: new Map<string, unknown>(), kept: [] as string[] }))
      try {
        await put()
      } catch (error) {
        if (!full(error) || !kept.length) throw error
        // The kept files took the space that the project needs. Until it is saved it still has them.
        await transact('readwrite', async (stores) => {
          for (const key of kept) {
            const one = await noteOf(stores.kept, key)
            if (one) release(stores, one, id)
          }
        })
        for (const key of kept) lost.set(key, error)
        await put()
      }
      return this.saved(record, files, byCommand, lost)
    })
  }
  private async saved({ id, updated, revision = 0 }: SavedProject, saved: File[], byCommand: boolean, lost: Map<string, unknown>) {
    // Not another reading of the record before, also when both were saved in the same millisecond.
    this.known.delete(id)
    this.remember(id, updated, saved)
    try {
      const { left, removed } = await transact('readwrite', async (stores) => {
        const list = await versionsIn(stores, id), whole = list.filter(({ record }) => !listFiles(record).some(({ key }) => lost.has(key)))
        if (!list.length) return { left: 0, removed: false }
        for (const one of list) if (!whole.includes(one)) stores.versions.delete(one.id)
        const stay = trim(stores, whole, false), [newest] = stay
        if (byCommand && newest && newest.last !== revision) stores.versions.put({ ...newest, last: revision })
        await prune(stores, id, stay)
        return { left: stay.length, removed: whole.length < list.length }
      })
      if (left) void this.check(id)
      if (removed) return `An earlier version was removed, because ${[...lost.values()].every(full) ? 'there was not enough free space for its files' : 'its files could not be kept'}.`
    } catch {
      // The next save or start does it.
    }
  }

  /** Drops the kept files that the project has again, after a comparison. It goes on beside other work. */
  private check(id: string) {
    this.checks.get(id)?.stop.abort()
    const stop = new AbortController(), job = this.compare(id, stop.signal).catch(() => {}).finally(() => {
      if (this.checks.get(id)?.stop === stop) this.checks.delete(id)
    })
    this.checks.set(id, { stop, job })
    return job
  }
  private async compare(id: string, signal: AbortSignal) {
    const { versions, kept } = await this.look(id), mine = [...keysOf(versions)].filter((key) => keptIn(kept, id, key))
    if (!mine.length) return
    const present = await this.present(id)
    if (!present) return
    const { found: now } = await this.byBase(present.stored, present.open), going = leaving(present.record!)
    for (const key of mine) {
      const stored = now.get(baseOf(key)), one = kept.get(key)!
      if (!stored) continue
      const [first, ...others] = await this.different(stored)
      if (others.length || !(await isSame(first, one.content, { signal, again: true })) || signal.aborted) continue
      await transact('readwrite', async (stores) => {
        const found = await noteOf(stores.kept, key), stamp = found?.stamps[id]
        // A save without the file changes the stamp before it begins. Without a stamp nobody knows whether one has begun.
        if (found && stamp && !stamp.startsWith(going) && claimOf(found, id) === claimOf(one, id)) release(stores, found, id)
      })
    }
  }
  /** Waits for the comparisons that are going on. */
  async idle() {
    while (this.checks.size) await Promise.all([...this.checks.values()].map(({ job }) => job))
  }

  async list(id: string): Promise<Version[]> {
    return (await this.look(id)).versions.map(({ id, time, why, duration }) => ({ id, time, why, length: duration }))
  }
  /** The projects that have versions. */
  projects() {
    return transact('readonly', async ({ versions }) => new Set(((await ask(versions.getAll())) as VersionRecord[]).map(({ project }) => project)))
  }
  /** A version as project.ts saves it, with its files, and its id. */
  open = (id: string, wanted: string) => this.inTurn(id, async () => {
    const { versions, kept } = await this.look(id)
    if (!versions.some((one) => one.id === wanted || (wanted.length >= 4 && one.id.startsWith(wanted)))) throw notFound(wanted)
    const version = findId(wanted, versions.map((one) => one.id), 'version'), { record } = versions.find((one) => one.id === version)!
    if ('packed' in record) return { version, record }
    const present = await this.present(id), { found: now } = await this.byBase(present?.stored ?? [], present?.open), files = new Map<string, Blob>()
    for (const { key, name } of listFiles(record)) {
      const mine = keptIn(kept, id, key), stored = now.get(baseOf(key)) ?? []
      const content = mine?.content ?? ((await this.different(stored)).length === 1 ? stored[0] : undefined)
      if (!content) throw new CommandError(5, `This version cannot be restored, because ${name} is missing.`)
      files.set(key, content)
    }
    return {
      version,
      record: replaceFiles(record, ({ key, name, type, lastModified }) => {
        const content = files.get(key)!
        if (content instanceof File && content.name === name && content.type === type) return content
        const file = new File([content], name, { type, lastModified })
        link(file, content)
        return file
      }),
    }
  })

  /** Removes the versions of a project that is gone for good. */
  forget = (id: string) => this.inTurn(id, async () => {
    this.known.delete(id)
    await transact('readwrite', async (stores) => {
      for (const one of await versionsIn(stores, id)) stores.versions.delete(one.id)
      await prune(stores, id, [])
    })
  })
  /** Comes when MattCut starts. `alone` does something with a project, unless a page has it open. */
  async start(alone: (id: string, work: () => Promise<void>) => Promise<unknown>) {
    const ids = await transact('readonly', async ({ versions, kept }) => {
      const all = (await ask(versions.getAll())) as VersionRecord[], notes = await notesIn(kept)
      return new Set([...all.map(({ project }) => project), ...notes.flatMap(({ projects }) => projects)])
    })
    for (const id of ids) {
      try {
        const left = await transact('readwrite', async (stores) => {
          const stay = trim(stores, await versionsIn(stores, id), true)
          await prune(stores, id, stay)
          return stay.length
        })
        if (!left) continue
        // Nobody is saving the project now, so what a stopped MattCut was about to change does not count any more.
        await alone(id, async () => {
          if (!(await this.read(id))) return this.forget(id)
          await transact('readwrite', async ({ kept }) => {
            for (const one of await notesIn(kept)) if (one.projects.includes(id) && (one.stamps[id] ?? id + ' ').startsWith(id + ' ')) kept.put({ ...one, stamps: { ...one.stamps, [id]: uid() } })
          })
        })
        await this.check(id)
      } catch {
        // The others go on, and the next start tries this one again.
      }
    }
  }
}
const notFound = (id: string) => new CommandError(3, `There is no version "${id}".`, 'Use mattcut project versions to see them.')
