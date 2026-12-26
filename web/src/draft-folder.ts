import { packageProject } from './portable'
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
    case 'NoModificationAllowedError':
    case 'NotAllowedError':
      return 'MattCut may not write there. Choose another folder.'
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

async function store(key: string, value: unknown) {
  const db = await database()
  return new Promise<void>((resolve, reject) => {
    const transaction = db.transaction('settings', 'readwrite')
    const settings = transaction.objectStore('settings')
    if (value === null) settings.delete(key)
    else settings.put(value, key)
    transaction.oncomplete = () => resolve()
    transaction.onabort = () => reject(transaction.error)
  })
}

export const readDraftFolder = () => setting<DraftFolder>('folder')
export const saveDraftFolder = (value: DraftFolder | null) => store('folder', value)

async function draftFileName(folder: DraftFolder, project: Project) {
  const key = `${folder.id}/${project.id}`
  const saved = await setting<string>(key)
  if (saved) return saved
  const stem =
    project.name
      .normalize('NFC')
      .replace(/[^\p{L}\p{N} ._-]/gu, '-')
      .slice(0, 64)
      .replace(/^[. ]+|[. ]+$/g, '') || 'Draft'
  while (true) {
    const name = `${stem} (${crypto.randomUUID()}).mattcut`
    try {
      await folder.directory.getFileHandle(name)
    } catch (error) {
      if (!(error instanceof DOMException) || error.name !== 'NotFoundError') throw error
      await store(key, name)
      return name
    }
  }
}

export async function writeDraft(folder: DraftFolder, project: Project, signal: AbortSignal) {
  await navigator.locks.request(`mattcut-draft:${folder.id}:${project.id}`, { signal }, async () => {
    const packed = await packageProject(project)
    signal.throwIfAborted()
    if ((await readDraftFolder())?.id !== folder.id) throw Error('Folder settings have changed.')
    const name = await draftFileName(folder, project)
    signal.throwIfAborted()
    const file = await folder.directory.getFileHandle(name, { create: true })
    const stream = await file.createWritable()
    try {
      signal.throwIfAborted()
      await stream.write(packed)
      signal.throwIfAborted()
      await stream.close()
    } catch (error) {
      await stream.abort().catch(() => {})
      throw error
    }
  })
}
