import { listed } from './not-saved'
import { forProjectFile, MissingOriginals } from './originals'
import { headLimit, packageProject } from './portable'
import { projects, storedProject, type Project } from './project'

const writable = { mode: 'readwrite' } as const
type Directory = FileSystemDirectoryHandle & {
  keys(): AsyncIterableIterator<string>
  queryPermission(options: typeof writable): Promise<PermissionState>
  requestPermission(options: typeof writable): Promise<PermissionState>
}
type Picker = { showDirectoryPicker?: (options: typeof writable) => Promise<Directory> }
export type DraftFolder = { id: string; directory: Directory }

export const supportsDraftFolder = () => typeof (window as Picker).showDirectoryPicker === 'function'
export const chooseDraftFolder = () => (window as Picker).showDirectoryPicker!(writable)
export const folderPermission = (folder: DraftFolder) => folder.directory.queryPermission(writable)
export const reconnectFolder = (folder: DraftFolder) => folder.directory.requestPermission(writable)

/** Why a copy could not be written, for a folder that MattCut has access to. */
export function saveProblem(error: unknown) {
  const { name, message = '' } = (error ?? {}) as Partial<Error>
  switch (name) {
    case 'NotFoundError':
      return 'The folder is missing. Bring it back or choose another one.'
    case 'InvalidStateError':
    case 'NoModificationAllowedError':
    case 'NotAllowedError':
      return 'MattCut cannot write there. The folder may be read-only, or another program may be using the file.'
    case 'QuotaExceededError':
      return 'There is not enough free space.'
    default:
      return message
  }
}

/** Names the projects whose copies are missing, with the reason of the latest failure. */
export function missingCopies(projects: { name: string; error: unknown; last: number }[]) {
  const names = listed(projects.map(({ name }) => name || 'Untitled edit'), 'projects')
  const latest = projects.reduce((a, b) => (b.last > a.last ? b : a))
  return `Folder save failed for ${names}. ${saveProblem(latest.error)}`.trim()
}

let opening: Promise<IDBDatabase> | undefined
function database() {
  if (!opening)
    opening = new Promise((resolve, reject) => {
      const request = indexedDB.open('mattcut-draft-folder', 1)
      request.onupgradeneeded = () => request.result.createObjectStore('settings')
      request.onsuccess = () => resolve(request.result)
      request.onerror = () => reject(request.error)
    })
  return opening
}

async function request<T>(ask: (settings: IDBObjectStore) => IDBRequest<T>): Promise<T> {
  const db = await database()
  return new Promise((resolve, reject) => {
    const request = ask(db.transaction('settings').objectStore('settings'))
    request.onsuccess = () => resolve(request.result)
    request.onerror = () => reject(request.error)
  })
}
const setting = <T>(key: string) => request<T | undefined>((settings) => settings.get(key))

/** Stores all these values, or none of them. */
async function store(values: Record<string, unknown>) {
  const db = await database()
  return new Promise<void>((resolve, reject) => {
    const transaction = db.transaction('settings', 'readwrite')
    const settings = transaction.objectStore('settings')
    for (const [key, value] of Object.entries(values))
      if (value === null) settings.delete(key)
      else settings.put(value, key)
    transaction.oncomplete = () => resolve()
    transaction.onabort = () => reject(transaction.error)
  })
}

export const readDraftFolder = () => setting<DraftFolder>('folder')
export const saveDraftFolder = (value: DraftFolder | null) => store({ folder: value })

/** Says whether drafts go into a folder now. One that cannot be read counts as none. */
export async function folderConnected(read = readDraftFolder) {
  try {
    const folder = await read()
    return !!folder && (await folderPermission(folder)) === 'granted'
  } catch {
    return false
  }
}

/** Makes a name that is free in the folder and stores it for the project, with the reason until a copy has arrived. */
async function newFileName(folder: DraftFolder, project: Project, key: string, moved: Moved | null = null) {
  const stem =
    project.name
      .normalize('NFC')
      .replace(/[^\p{L}\p{N} ._-]/gu, '-')
      .slice(0, 64)
      .replace(/^[. ]+|[. ]+$/g, '') || 'Draft'
  while (true) {
    const name = `${stem} (${crypto.randomUUID()}).mattcut`
    if (await fileIn(folder, name)) continue
    // A note never speaks of another file than the one with the stored name.
    await store({ [key]: name, [key + '/moved']: moved, [key + '/written']: null })
    return name
  }
}

/** The file as it is now, or nothing when it is not there. */
async function fileIn(folder: DraftFolder, name: string) {
  try {
    return await (await folder.directory.getFileHandle(name)).getFile()
  } catch (error) {
    if (!(error instanceof DOMException) || error.name !== 'NotFoundError') throw error
  }
}

const pieceSize = 4 * 1024 * 1024
/** Compares piece by piece. Files that cannot be read count as different. */
async function sameContents(one: Blob, other: Blob, signal: AbortSignal) {
  if (one.size !== other.size) return false
  try {
    for (let from = 0; from < one.size; from += pieceSize) {
      signal.throwIfAborted()
      const [a, b] = await Promise.all(
        [one, other].map(async (file) => new Uint8Array(await file.slice(from, from + pieceSize).arrayBuffer())),
      )
      if (a.length !== b.length || a.some((byte, i) => byte !== b[i])) return false
    }
    return true
  } catch {
    signal.throwIfAborted()
    return false
  }
}

/** What MattCut notes about a file after writing it, to see later whether it was changed elsewhere. */
type Written = { size: number; lastModified: number; digest?: string }
const written = ({ size, lastModified }: File, digest?: string): Written => ({ size, lastModified, digest })

/** The SHA-256 of the head of a package: its first 12 bytes and the scene with the list of the files. */
async function headDigest(file: Blob) {
  const start = await file.slice(0, 12).arrayBuffer()
  const length = start.byteLength < 12 ? 0 : new DataView(start).getUint32(8)
  if (length > headLimit) return ''
  const digest = await crypto.subtle.digest('SHA-256', await file.slice(0, 12 + length).arrayBuffer())
  return Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, '0')).join('')
}

/** On some drives and in cloud folders the time of a file changes by itself. The head then tells whose file it is. */
async function isLastWrite(file: File, note?: Written) {
  if (file.size !== note?.size) return false
  return file.lastModified === note.lastModified || (await headDigest(file).catch(() => '')) === note.digest
}

/** Why a copy went to a new file: the old one was changed elsewhere, or MattCut has no note about it. */
export type Moved = 'changed' | 'unknown'

/** A copy failed because linked files cannot be read. `clips` has the ids of all clips that use them. */
export class LinkedFileError extends Error {
  name = 'LinkedFileError'
  constructor(message: string, readonly clips: string[]) {
    super(message)
  }
}

/** The clips whose linked files cannot be read, and the names of these files, each file once. */
async function missingLinks({ clips }: Project) {
  const links = clips.filter((clip) => clip.linked)
  const readable = await Promise.all(
    links.map(({ file }) => file?.slice(0, 1).arrayBuffer().then(() => true, () => false)),
  )
  const missing = links.filter((_, i) => !readable[i]), files: typeof links = []
  for (const clip of missing) {
    const known = await Promise.all(files.map(({ linked }) => linked!.isSameEntry(clip.linked!)))
    if (!known.includes(true)) files.push(clip)
  }
  return { ids: missing.map(({ id }) => id), names: files.map(({ linked, name }) => linked!.name || name) }
}

/** Why a write failed: a missing folder and a missing media file give the same error. */
async function reasonOf(error: unknown, folder: DraftFolder, project: Project) {
  try {
    await folder.directory.keys().next()
  } catch (error) {
    return error
  }
  if (error instanceof MissingOriginals) return error
  const { ids, names } = await missingLinks(project)
  if (names.length) {
    const start = names.length > 1 ? 'Linked files are missing' : 'A linked file is missing'
    // The message is stored with the mark, so it is the same after a restart.
    return new LinkedFileError(`${start}: ${listed(names, 'files')}. Use Restore access or Relink folder in Media.`, ids)
  }
  // The folder is there, so its text would be wrong.
  return error instanceof DOMException && error.name === 'NotFoundError' ? Error(error.message) : error
}

/** Writes a copy of the project. A file that is not MattCut's own stays as it is, and the copy goes to a new one. */
export async function writeDraft(folder: DraftFolder, project: Project, signal: AbortSignal) {
  try {
    return await writeCopy(folder, project, signal)
  } catch (error) {
    const reason = await reasonOf(error, folder, project)
    throw signal.aborted ? error : reason
  }
}

async function writeCopy(folder: DraftFolder, project: Project, signal: AbortSignal): Promise<Moved | undefined> {
  return navigator.locks.request(`mattcut-draft:${folder.id}:${project.id}`, { signal }, async () => {
    const packed = await packageProject(await forProjectFile(project, false))
    signal.throwIfAborted()
    if ((await readDraftFolder())?.id !== folder.id) throw Error('Folder settings have changed.')
    const key = `${folder.id}/${project.id}`
    /** In an empty file without a note nothing can be lost. MattCut leaves one when it is stopped right after making it. */
    const isForeign = async (file: File, note?: Written) =>
      !(!file.size && !note) && !(await isLastWrite(file, note)) && !(await sameContents(file, packed, signal))
    let name = (await setting<string>(key)) ?? (await newFileName(folder, project, key))
    /** Also from an earlier write that failed after it went to a new file. */
    let moved = await setting<Moved>(key + '/moved')
    for (; ; name = await newFileName(folder, project, key, moved)) {
      signal.throwIfAborted()
      let note = await setting<Written>(key + '/written')
      const found = await fileIn(folder, name)
      if (found && (await isForeign(found, note))) {
        moved = note || moved === 'changed' ? 'changed' : 'unknown'
        continue
      }
      signal.throwIfAborted()
      const handle = await folder.directory.getFileHandle(name, { create: true })
      const before = found ?? (await handle.getFile())
      // A write that fails leaves the new file empty. With its note the next one still takes it for MattCut's own.
      if (!found && !before.size) await store({ [key + '/written']: (note = written(before, await headDigest(before))) })
      if (found) note = written(found, note?.digest)
      const stream = await handle.createWritable()
      try {
        signal.throwIfAborted()
        await stream.write(packed)
        signal.throwIfAborted()
        // Writing takes time, and closing replaces the file.
        const now = await fileIn(folder, name)
        if (now && (await isForeign(now, note))) {
          await stream.abort()
          moved = note || moved === 'changed' ? 'changed' : 'unknown'
          continue
        }
        signal.throwIfAborted()
        await stream.close()
      } catch (error) {
        await stream.abort().catch(() => {})
        throw error
      }
      // When MattCut is stopped before this, the next write keeps the file and makes another one.
      await store({ [key + '/written']: written(await handle.getFile(), await headDigest(packed)) })
      if (moved) await store({ [key + '/moved']: null }).catch(() => {})
      return moved
    }
  })
}

/** A project whose newest copy is not in the folder. Stored, so that a restart does not hide it. */
type Mark = {
  id: string
  name: string
  error: { name: string; message: string }
  /** When a copy failed for the first and for the last time. */
  first: number
  last: number
}
const markKey = (id: string) => 'failed/' + id
const waitingKey = (id: string) => 'waiting/' + id
const under = <T>(key: (id: string) => string) => request<T[]>((settings) => settings.getAll(IDBKeyRange.bound(key(''), key('\uffff'))))
/** The marks, and notes with the ids of the projects whose copies wait or are being written. */
const storedMarks = {
  all: () => under<Mark>(markKey),
  /** The mark takes the place of the note, unless a newer state waits. */
  put: (mark: Mark, waits: boolean) => store({ [markKey(mark.id)]: mark, ...(!waits && { [waitingKey(mark.id)]: null }) }),
  remove: (id: string) => store({ [markKey(id)]: null }),
  waiting: () => under<string>(waitingKey),
  wait: (id: string) => store({ [waitingKey(id)]: id }),
  arrived: (...ids: string[]) => store(Object.fromEntries(ids.map((id) => [waitingKey(id), null]))),
}

/** What a write fails with while another program uses the file. */
const inUse = ['InvalidStateError', 'NoModificationAllowedError']
const pauses = [2000, 10_000]

type Failure = {
  mark: Mark
  /** How often it was tried again since its last copy, and the timer of its next try. */
  count: number
  timer?: ReturnType<typeof setTimeout>
  /** Not while it is still tried again for the first time. */
  shown: boolean
}

/** Writes the newest state of each project to the folder, one after the other. */
export class DraftQueue {
  /** Without a state the project is written as it is stored. */
  private queue = new Map<string, Project | undefined>()
  private failures = new Map<string, Failure>()
  /** Deleted projects. A write that still runs for one marks nothing. */
  private deleted = new Set<string>()
  /** The projects with a note, so that the next start writes their copies. */
  private waiting = new Set<string>()
  private lastFailure = 0
  private timer?: ReturnType<typeof setTimeout>
  private active: { folder: DraftFolder; controller: AbortController } | null = null
  private writing = false
  /** The project that is written at this moment. */
  private current?: string
  /** What is missing, or the word for it, may have changed. */
  changed = () => {}
  /** MattCut has access again, so everything that is missing is tried with the next start. */
  reconnected = false
  /** The folder was just chosen and has no copy yet, so every error is reported at once. */
  justChosen = false

  constructor(
    private saved: (moved: Moved | undefined, id: string) => void,
    private failed: (error: unknown, denied: boolean, id: string) => void,
    private write = writeDraft,
    private stored = storedProject,
    private marks = storedMarks,
    private list: () => Promise<{ id: string; deleted: boolean }[]> = projects,
  ) {}

  /** The projects whose newest copy is missing, in the order in which they failed. */
  get missing() {
    return [...this.failures.values()].filter(({ shown }) => shown).map(({ mark }) => mark)
  }

  /** Whether the copies are there. A project that is shown as missing and waits for the timer of its next try is not being saved. */
  get word() {
    const { missing } = this
    // Every failure is one that is not shown yet here, so its next try is still to come.
    if (!missing.length) return this.active && (this.queue.size || this.current || this.failures.size) ? 'Saving…' : 'Connected'
    return missing.every(({ id }) => this.queue.has(id) || this.current === id) ? 'Saving…' : 'Not saving'
  }

  /** Takes over what failed or waited before MattCut was started, except for projects that were deleted or removed since. */
  async load() {
    const [marks, waiting] = await Promise.all([this.marks.all(), this.marks.waiting().catch(() => [])])
    // When the list cannot be read, every mark and note stays.
    const drafts = marks.length || waiting.length ? await this.list().catch(() => undefined) : undefined
    const isGone = (id: string) => drafts && !drafts.some((draft) => draft.id === id && !draft.deleted)
    for (const id of waiting) {
      this.waiting.add(id)
      if (isGone(id)) this.arrived(id)
    }
    for (const mark of marks.sort((a, b) => a.first - b.first)) {
      if (isGone(mark.id)) {
        void this.marks.remove(mark.id).catch(() => {})
        continue
      }
      this.failures.set(mark.id, { mark, count: 0, shown: true })
      this.lastFailure = Math.max(this.lastFailure, mark.last)
    }
  }

  start(folder: DraftFolder) {
    if (this.active?.folder === folder) return
    this.stop()
    this.active = { folder, controller: new AbortController() }
    if (this.justChosen || this.reconnected) this.queueMissing()
    this.reconnected = false
    for (const id of this.waiting) if (!this.queue.has(id)) this.put(id)
  }

  /** Ends all writing. What failed is still known. */
  stop() {
    clearTimeout(this.timer)
    this.failures.forEach((failure) => {
      clearTimeout(failure.timer)
      failure.count = 0
      failure.shown = true
    })
    const { active } = this
    active?.controller.abort()
    this.active = null
    this.queue.clear()
    if (active) this.changed()
  }

  /** Removes all notes, because there is no folder any more. */
  async forgetWaiting() {
    this.waiting.clear()
    await this.marks.waiting().then((ids) => this.marks.arrived(...ids)).catch(() => {})
  }

  add(project: Project, now: boolean) {
    clearTimeout(this.timer)
    clearTimeout(this.failures.get(project.id)?.timer)
    this.deleted.delete(project.id)
    this.put(project.id, project)
    if (now) void this.flush()
    else this.timer = setTimeout(() => void this.flush(), 650)
  }

  private put(id: string, project?: Project) {
    this.queue.set(id, project)
    if (!this.waiting.has(id)) {
      this.waiting.add(id)
      void this.marks.wait(id).catch(() => {})
    }
    this.changed()
  }

  /** Writes the open project and every one whose copy is missing. */
  retry(open: Project) {
    this.queueMissing()
    this.add(open, true)
  }

  private queueMissing() {
    this.failures.forEach(({ timer }, id) => {
      clearTimeout(timer)
      if (!this.queue.has(id)) this.put(id)
    })
  }

  /** For a deleted project no copy is missing. */
  forget(id: string) {
    this.deleted.add(id)
    this.arrived(id)
    this.settle(id)
  }

  private arrived(id: string) {
    if (this.waiting.delete(id)) void this.marks.arrived(id).catch(() => {})
  }

  private settle(id: string) {
    const failure = this.failures.get(id)
    if (!failure) return
    clearTimeout(failure.timer)
    this.failures.delete(id)
    void this.marks.remove(id).catch(() => {})
  }

  /** Marks a failed copy and plans the next try, unless the error is another one or all tries are used up. */
  private fail(id: string, project: Project | undefined, error: unknown, name = project?.name) {
    if (this.deleted.has(id)) return false
    const before = this.failures.get(id), count = before?.count ?? 0
    const again = error instanceof DOMException && inUse.includes(error.name) && count < pauses.length
    // Also in order within the same millisecond.
    const last = (this.lastFailure = Math.max(Date.now(), this.lastFailure + 1))
    const mark: Mark = {
      id,
      name: name ?? before?.mark.name ?? '',
      error: error instanceof Error ? { name: error.name, message: error.message } : { name: '', message: '' },
      first: before?.mark.first ?? last,
      last,
    }
    const failure: Failure = { mark, count: count + Number(again), shown: !again || this.justChosen || !!before?.shown }
    // A newer state that came in meanwhile is the next try.
    if (again && !this.queue.has(id))
      failure.timer = setTimeout(() => {
        this.put(id, project)
        void this.flush()
      }, pauses[count])
    this.failures.set(id, failure)
    const waits = this.queue.has(id)
    if (!waits) this.waiting.delete(id)
    void this.marks.put(mark, waits).catch(() => {})
    return failure.shown
  }

  private async flush() {
    if (this.writing) return
    this.writing = true
    try {
      while (this.active && this.queue.size) {
        const target = this.active
        const [id, queued] = this.queue.entries().next().value!
        this.queue.delete(id)
        this.current = id
        let project = queued
        try {
          project ??= await this.stored(id)
          if (this.active !== target) continue
          const moved = project && (await this.write(target.folder, project, target.controller.signal))
          if (this.active !== target) continue
          this.settle(id)
          // An edit during the write waits for its own copy.
          if (!this.queue.has(id)) this.arrived(id)
          // A deleted project was not written.
          if (!project) continue
          this.justChosen = false
          this.saved(moved, id)
        } catch (error) {
          const denied =
            error instanceof DOMException &&
            error.name === 'NotAllowedError' &&
            (await folderPermission(target.folder).catch(() => 'denied')) !== 'granted'
          if (this.active !== target) continue
          const shown = this.fail(id, queued, error, project?.name)
          if (!shown && !denied) continue
          if (denied) {
            // The others that wait get no copy either.
            const others = [...this.queue]
            this.stop()
            for (const [other, one] of others) this.fail(other, one, error)
          }
          this.failed(error, denied, id)
        } finally {
          this.current = undefined
          this.changed()
        }
      }
    } finally {
      this.writing = false
    }
  }
}
