// Small working copies of large videos. Only the preview shows them.
import { useEffect, useRef } from 'react'
import { addJobs, cacheState, openCache, wantFiles, type CacheState } from './cache'
import { useStoredChoice } from './choice'
import type { Clip } from './model'
import type { Media, Project } from './project'

const pieces = 16
const pieceSize = 64 * 1024
const keys = new WeakMap<File, Promise<string>>()
const known = new WeakMap<File, string>()

/** Tells a file by its size and pieces of its content, so that the same video in two projects counts as one. */
async function hash(file: File) {
  const data = new Uint8Array(8 + pieces * pieceSize)
  new DataView(data.buffer).setBigUint64(0, BigInt(file.size))
  await Promise.all(Array.from({ length: pieces }, async (_, i) => {
    const from = Math.round((Math.max(0, file.size - pieceSize) * i) / (pieces - 1))
    data.set(new Uint8Array(await file.slice(from, from + pieceSize).arrayBuffer()), 8 + i * pieceSize)
  }))
  const digest = await crypto.subtle.digest('SHA-256', data)
  return Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, '0')).join('')
}
export function fileKey(file: File) {
  let key = keys.get(file)
  if (!key) {
    key = hash(file)
    keys.set(file, key)
    key.then((value) => known.set(file, value), () => keys.delete(file))
  }
  return key
}
/** The key of a file that was read before. */
export const knownKey = (file: File) => known.get(file)

const shortEdge = ({ width, height }: Clip) => Math.min(width, height)
export const canCopy = (clip: Media): clip is Media & { file: File } => clip.kind === 'video' && !!clip.file && !clip.offline && shortEdge(clip) > 540
/** More than Full HD, or more than 40 Mbps. */
export const isLarge = (clip: Media) =>
  canCopy(clip) && (clip.width * clip.height > 1920 * 1088 || (clip.file.size * 8) / clip.duration > 40_000_000)

/** The name of the copy of a video in the store, whether it was made or not. */
export function copyName(clip: Media) {
  const key = canCopy(clip) && known.get(clip.file)
  return key ? 'copy-' + key : undefined
}
export const hasCopy = ({ entries }: CacheState, clip: Media) => entries.has(copyName(clip) ?? '')
/** The large videos without a copy that is made or on its way. */
export const withoutCopy = (state: CacheState, clips: Media[]) =>
  clips.filter((clip) => isLarge(clip) && !hasCopy(state, clip) && !state.jobs.some(({ name }) => name === copyName(clip)))

export async function makeCopies(clips: Media[], report: (message: string) => void) {
  await openCache()
  const { inspect } = await import('./make-copy')
  for (const clip of clips) {
    if (!canCopy(clip)) continue
    const { file, duration, name: title } = clip, name = 'copy-' + (await fileKey(file))
    if (cacheState().entries.has(name)) continue
    const failed = (message = '') => report(message || `A preview copy cannot be made for ${title}.`)
    const found = await inspect(file)
    if (!found) {
      failed()
      continue
    }
    const { bitrate } = found, bytes = ((bitrate * duration) / 8) * 1.1
    addJobs([{ name, kind: 'copy', label: 'Preview copy · ' + title, bytes, failed, request: () => ({ type: 'copy', name, file, duration, bitrate, bytes }) }])
  }
}

export const copyChoices = { ask: 'When I ask', auto: 'Automatically for large videos' }
export type CopyChoice = keyof typeof copyChoices

/** Lets the preview use the copies of a project, and makes the missing ones after an import and when a project opens. */
export function useCopies(p: Project, report: (message: string) => void) {
  const [choice, choose] = useStoredChoice<CopyChoice>('mattcut-preview-copies', copyChoices, 'ask')
  const seen = useRef({ project: '', files: new WeakSet<File>() })
  useEffect(() => {
    let stale = false
    if (seen.current.project !== p.id) seen.current = { project: p.id, files: new WeakSet() }
    const { files } = seen.current
    const fresh = p.clips.filter((clip) => clip.file && !files.has(clip.file))
    for (const { file } of fresh) files.add(file!)
    void (async () => {
      await openCache()
      await Promise.allSettled(p.clips.flatMap(({ file }) => (file ? [fileKey(file)] : [])))
      if (stale) return
      wantFiles('copy', p.clips.flatMap((clip) => copyName(clip) ?? []))
      if (choice === 'auto' && cacheState().supported) await makeCopies(withoutCopy(cacheState(), fresh), report)
    })()
    return () => {
      stale = true
    }
  }, [p.id, p.clips])
  return { choice, choose }
}
