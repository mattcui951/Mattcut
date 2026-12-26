import { headLimit, packageProject } from './portable'
import type { Project } from './project'

const writable = { mode: 'readwrite' } as const
type Directory = FileSystemDirectoryHandle & {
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
  if (!(error instanceof Error)) return ''
  switch (error.name) {
    case 'NotFoundError':
      return 'The folder is missing. Bring it back or choose another one.'
    case 'InvalidStateError':
    case 'NoModificationAllowedError':
    case 'NotAllowedError':
      return 'MattCut cannot write there. The folder may be read-only, or another program may be using the file.'
    case 'QuotaExceededError':
      return 'There is not enough free space.'
    default:
      return error.message
  }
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

async function setting<T>(key: string): Promise<T | undefined> {
  const db = await database()
  return new Promise((resolve, reject) => {
    const request = db.transaction('settings').objectStore('settings').get(key)
    request.onsuccess = () => resolve(request.result)
    request.onerror = () => reject(request.error)
  })
}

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
    await store({ [key]: name, [key + '/moved']: moved })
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

/** Writes a copy of the project. A file that is not MattCut's own stays as it is, and the copy goes to a new one. */
export async function writeDraft(folder: DraftFolder, project: Project, signal: AbortSignal): Promise<Moved | undefined> {
  return navigator.locks.request(`mattcut-draft:${folder.id}:${project.id}`, { signal }, async () => {
    const packed = await packageProject(project)
    signal.throwIfAborted()
    if ((await readDraftFolder())?.id !== folder.id) throw Error('Folder settings have changed.')
    const key = `${folder.id}/${project.id}`
    const isForeign = async (file: File, note?: Written) =>
      !(await isLastWrite(file, note)) && !(await sameContents(file, packed, signal))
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

/** What a write fails with while another program uses the file. */
const inUse = ['InvalidStateError', 'NoModificationAllowedError']
const pauses = [2000, 10_000]

/** Writes the newest state of each project to the folder, one after the other. */
export class DraftQueue {
  private queue = new Map<string, Project>()
  /** For each project, how often it was tried again since its last copy, and the timer of its next try. */
  private tries = new Map<string, { count: number; timer?: ReturnType<typeof setTimeout> }>()
  private timer?: ReturnType<typeof setTimeout>
  private active: { folder: DraftFolder; controller: AbortController } | null = null
  private writing = false
  /** The folder was just chosen and has no copy yet, so every error is reported at once. */
  justChosen = false

  constructor(
    private saved: (moved?: Moved) => void,
    private failed: (error: unknown, denied: boolean) => void,
    private write = writeDraft,
  ) {}

  start(folder: DraftFolder) {
    if (this.active?.folder === folder) return
    this.stop()
    this.active = { folder, controller: new AbortController() }
  }

  stop() {
    clearTimeout(this.timer)
    this.tries.forEach(({ timer }) => clearTimeout(timer))
    this.tries.clear()
    this.active?.controller.abort()
    this.active = null
    this.queue.clear()
  }

  add(project: Project, now: boolean) {
    clearTimeout(this.timer)
    clearTimeout(this.tries.get(project.id)?.timer)
    this.queue.set(project.id, project)
    if (now) void this.flush()
    else this.timer = setTimeout(() => void this.flush(), 650)
  }

  /** Plans the next try, unless the error is another one or all tries are used up. */
  private tryAgain(project: Project, error: unknown) {
    const { id } = project
    const count = this.tries.get(id)?.count ?? 0
    if (!(error instanceof DOMException) || !inUse.includes(error.name) || count >= pauses.length) return false
    // A newer state that came in meanwhile is the next try.
    const timer = this.queue.has(id) ? undefined : setTimeout(() => this.add(project, true), pauses[count])
    this.tries.set(id, { count: count + 1, timer })
    return true
  }

  private async flush() {
    if (this.writing) return
    this.writing = true
    try {
      while (this.active && this.queue.size) {
        const target = this.active
        const [id, project] = this.queue.entries().next().value!
        this.queue.delete(id)
        try {
          const moved = await this.write(target.folder, project, target.controller.signal)
          if (this.active !== target) continue
          this.tries.delete(id)
          this.justChosen = false
          this.saved(moved)
        } catch (error) {
          const denied =
            error instanceof DOMException &&
            error.name === 'NotAllowedError' &&
            (await folderPermission(target.folder).catch(() => 'denied')) !== 'granted'
          if (this.active !== target || (this.tryAgain(project, error) && !this.justChosen)) continue
          if (denied) this.stop()
          this.failed(error, denied)
        }
      }
    } finally {
      this.writing = false
    }
  }
}
