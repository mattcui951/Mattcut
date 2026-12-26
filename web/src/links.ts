import { importMedia } from './import-problems'
import { loadMedia, type Media } from './project'

type ReadableFileHandle = FileSystemFileHandle & {
  requestPermission?: (options: { mode: 'read' }) => Promise<PermissionState>
}
type ReadableDirectoryHandle = FileSystemDirectoryHandle & {
  values(): AsyncIterableIterator<FileSystemFileHandle | ReadableDirectoryHandle>
}
type PickerWindow = Window & {
  showOpenFilePicker?: (options: {
    multiple: boolean
    types: { description: string; accept: Record<string, string[]> }[]
  }) => Promise<FileSystemFileHandle[]>
  showDirectoryPicker?: (options: { mode: 'read' }) => Promise<ReadableDirectoryHandle>
}

export const mediaPicker = () => window as PickerWindow

const videoExtensions = ['.mp4', '.m4v', '.mov', '.webm', '.mkv', '.ogv', '.avi', '.mpeg', '.mpg']
const imageExtensions = ['.jpg', '.jpeg', '.png', '.webp', '.avif', '.gif', '.bmp', '.ico', '.svg']

async function fingerprint(file: File, signal?: AbortSignal) {
  // Hash bounded chunks so validating a large video does not allocate its full size.
  const chunkSize = 4 * 1024 * 1024
  const hashes = new Uint8Array(Math.ceil(file.size / chunkSize) * 32)
  for (let offset = 0, index = 0; offset < file.size; offset += chunkSize, index += 32) {
    signal?.throwIfAborted()
    const chunk = await file.slice(offset, offset + chunkSize).arrayBuffer()
    hashes.set(new Uint8Array(await crypto.subtle.digest('SHA-256', chunk)), index)
  }
  signal?.throwIfAborted()
  const digest = await crypto.subtle.digest('SHA-256', hashes)
  return Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, '0')).join('')
}

function sameKind(file: File, kind: Media['kind']) {
  if (file.type.startsWith(kind + '/')) return true
  if (file.type.startsWith(kind === 'video' ? 'image/' : 'video/')) return false
  const extensions = kind === 'video' ? videoExtensions : imageExtensions
  const name = file.name.toLowerCase()
  return extensions.some((extension) => name.endsWith(extension))
}

function sameMetadata(clip: Media, file: File) {
  const identity = clip.linkedIdentity
  return identity && file.name === identity.name && file.size === identity.size && sameKind(file, clip.kind)
}

function online(clip: Media, linked: FileSystemFileHandle, file: File): Media {
  return { ...clip, linked, file, url: URL.createObjectURL(file), offline: false }
}

/** `unreadable` are the clips whose files were found missing since the project was opened. */
export const isMissing = (clip: Media, unreadable: ReadonlySet<string>) =>
  !!clip.linked && (!!clip.offline || unreadable.has(clip.id))

export function mediaForStorage(clip: Media): Media {
  return clip.linked ? { ...clip, file: undefined, url: '' } : clip
}

export async function restoreMedia(clip: Media): Promise<Media> {
  if (!clip.linked) return clip
  const fallback: Media = {
    ...mediaForStorage(clip),
    offline: true,
    url: clip.kind === 'image' ? clip.thumb : '',
  }
  try {
    const file = await clip.linked.getFile()
    if (sameMetadata(clip, file) && (await fingerprint(file)) === clip.linkedIdentity?.digest) {
      return online(clip, clip.linked, file)
    }
  } catch {
    // Loading a draft never asks for access. Keep the saved poster available.
  }
  return fallback
}

export async function importLinkedFiles(): Promise<FileSystemFileHandle[]> {
  const picker = mediaPicker()
  if (!picker.showOpenFilePicker) return []
  return picker.showOpenFilePicker({
    multiple: true,
    types: [
      { description: 'Video and images', accept: { 'video/*': videoExtensions, 'image/*': imageExtensions } },
    ],
  })
}

export async function loadLinkedFile(linked: FileSystemFileHandle) {
  const file = await linked.getFile()
  return importMedia(file, async () => {
    const digest = await fingerprint(file)
    return { ...(await loadMedia(file)), linked, linkedIdentity: { name: file.name, size: file.size, digest } }
  })
}

export function canRequestLinkedAccess(clip: Media) {
  return !!(clip.linked as ReadableFileHandle | undefined)?.requestPermission
}

export async function restoreLinkedAccess(clip: Media) {
  const handle = clip.linked as ReadableFileHandle | undefined
  if (!handle?.requestPermission || (await handle.requestPermission({ mode: 'read' })) !== 'granted') {
    throw Error('Read access was not granted.')
  }
  return restoreMedia(clip)
}

export type LinkCandidate = {
  path: string
  handle: FileSystemFileHandle
}

export async function findLinkedFiles(clips: Media[], signal: AbortSignal) {
  const picker = mediaPicker()
  const root = await picker.showDirectoryPicker?.({ mode: 'read' })
  const matches = new Map<string, LinkCandidate[]>()
  const wanted = new Map<string, Media[]>()
  for (const clip of clips) {
    const name = clip.linkedIdentity?.name
    if (name) wanted.set(name, [...(wanted.get(name) ?? []), clip])
  }
  if (!root || !wanted.size) return matches
  const directories = [{ handle: root, path: root.name }]
  while (directories.length) {
    const directory = directories.pop()!
    for await (const handle of directory.handle.values()) {
      signal.throwIfAborted()
      const path = directory.path + '/' + handle.name
      if (handle.kind === 'directory') {
        directories.push({ handle: handle as ReadableDirectoryHandle, path })
        continue
      }
      const entries = wanted.get(handle.name)
      if (!entries) continue
      try {
        const file = await (handle as FileSystemFileHandle).getFile()
        const eligible = entries.filter((clip) => sameMetadata(clip, file))
        if (!eligible.length) continue
        const digest = await fingerprint(file, signal)
        for (const clip of eligible.filter((item) => item.linkedIdentity?.digest === digest)) {
          matches.set(clip.id, [
            ...(matches.get(clip.id) ?? []),
            { path, handle: handle as FileSystemFileHandle },
          ])
        }
      } catch (error) {
        signal.throwIfAborted()
        if (
          !(error instanceof DOMException) ||
          !['NotFoundError', 'NotAllowedError', 'NotReadableError'].includes(error.name)
        ) {
          throw error
        }
      }
    }
  }
  return matches
}

export async function acceptLinkedFile(clip: Media, handle: FileSystemFileHandle) {
  return restoreMedia({ ...clip, linked: handle })
}
