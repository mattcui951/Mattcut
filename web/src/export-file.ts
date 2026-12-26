import type { StreamTargetChunk } from 'mediabunny'

/** Ends the export with its message. Another encoder would not help. */
export class ExportError extends Error {}

type SyncAccess = { write: (data: Uint8Array, options: { at: number }) => number; close: () => void }
type WorkerFileHandle = FileSystemFileHandle & { createSyncAccessHandle: () => Promise<SyncAccess> }

// Finished exports stay in the browser's private storage while they are on screen, named <id>.<format>.
const folder = 'exports'
const lockName = (id: string) => 'mattcut-export:' + id
export const directory = async (name = folder) =>
  (await navigator.storage.getDirectory()).getDirectoryHandle(name, { create: true })

export const sizeText = (bytes: number) =>
  bytes < 1e9 ? `${bytes && Math.max(1, Math.round(bytes / 1e6))} MB` : `${(bytes / 1e9).toFixed(1)} GB`
/** `cause` is one more sentence that says how the lack of space was found. */
export const noSpace = (bytes: number, what = 'this', cause?: string) =>
  new ExportError(`Not enough free space for ${what}. It needs about ${sizeText(bytes)}.`, { cause })

export type ExportFile = {
  writable: WritableStream<StreamTargetChunk>
  /** The finished file. It stays on disk and is not read into memory. */
  finish: (type: string) => Promise<Blob>
  /** Closes and deletes the partial file. */
  remove: () => Promise<void>
}

/** Opens a file to write to, or gives nothing where private storage is unavailable. */
export async function openExportFile(name: string, bytes: number, where = folder): Promise<ExportFile | undefined> {
  const full = (cause: string) => noSpace(bytes, where === folder ? 'this export' : undefined, cause)
  let files: FileSystemDirectoryHandle
  try {
    files = await directory(where)
  } catch {
    return undefined
  }
  const { quota, usage = 0 } = await navigator.storage.estimate()
  if (quota !== undefined && quota - usage < bytes) throw full(`MattCut can still use ${sizeText(Math.max(0, quota - usage))}.`)

  let write: (chunk: StreamTargetChunk) => void | Promise<void>
  let close: () => void | Promise<void>
  let handle: FileSystemFileHandle
  const discard = () => files.removeEntry(name).catch(() => undefined)
  try {
    handle = await files.getFileHandle(name, { create: true })
    if (typeof document === 'undefined') {
      const access = await (handle as WorkerFileHandle).createSyncAccessHandle()
      write = ({ data, position }) => {
        const stored = access.write(data, { at: position })
        if (stored < data.byteLength) throw full(`A write stored only ${sizeText(stored)} of ${sizeText(data.byteLength)}.`)
      }
      close = () => access.close()
    } else {
      const stream = await handle.createWritable()
      write = (chunk) => stream.write(chunk)
      close = () => stream.close()
    }
  } catch {
    await discard()
    return undefined
  }
  let closing: Promise<void> | undefined, length = 0
  const closeOnce = () => (closing ??= Promise.resolve(close()))
  return {
    writable: new WritableStream<StreamTargetChunk>({
      async write(chunk) {
        try {
          await write(chunk)
          length = Math.max(length, chunk.position + chunk.data.byteLength)
        } catch (error) {
          throw error instanceof DOMException && error.name === 'QuotaExceededError' ? full(`The storage was full after ${sizeText(length)}.`) : error
        }
      },
      close: closeOnce,
    }),
    async finish(type) {
      await closeOnce()
      const file = await handle.getFile()
      return file.slice(0, file.size, type)
    },
    async remove() {
      await closeOnce().catch(() => undefined)
      await discard()
    },
  }
}

/** Removes the file with this name, with any extension. */
export async function removeFiles(id: string, where = folder) {
  const files = await directory(where)
  const names: string[] = []
  for await (const name of files.keys()) if (name === id || name.startsWith(id + '.')) names.push(name)
  for (const name of names)
    // A worker that was just stopped can keep its file open for a moment.
    for (let attempt = 0; attempt < 20; attempt++) {
      try {
        await files.removeEntry(name)
        break
      } catch {
        await new Promise((resolve) => setTimeout(resolve, 50))
      }
    }
}

/** Marks an export as in use, so that no other tab removes its file. Calling the result removes the file. */
export async function holdExport(id: string): Promise<() => Promise<void>> {
  const release = await new Promise<() => void>((held, failed) => {
    navigator.locks.request(lockName(id), () => new Promise<void>((done) => held(done))).catch(failed)
  })
  return async () => {
    await removeFiles(id).catch(() => undefined)
    release()
  }
}

/** Removes files left by a closed or crashed page. Files another tab still shows are locked and stay until it lets go. */
export async function cleanExports() {
  try {
    const ids = new Set<string>()
    for await (const name of (await directory()).keys()) ids.add(name.split('.')[0])
    // Waits for a file in use. A page that just closed can still hold its lock for a moment.
    await Promise.all([...ids].map((id) => navigator.locks.request(lockName(id), () => removeFiles(id))))
  } catch {
    // Without private storage there is nothing to remove.
  }
}
