// Small working copies of large videos. Only the preview shows them.
import { useEffect, useRef } from 'react'
import { addJobs, cacheState, openCache, wantFiles, type CacheState } from './cache'
import { useStoredChoice } from './choice'
import { fileKey, knownKey } from './file-key'
import type { Clip } from './model'
import type { Media, Project } from './project'

const shortEdge = ({ width, height }: Clip) => Math.min(width, height)
export const canCopy = (clip: Media): clip is Media & { file: File } => clip.kind === 'video' && !!clip.file && !clip.offline && shortEdge(clip) > 540
/** More than Full HD, or more than 40 Mbps. */
export const isLarge = (clip: Media) =>
  canCopy(clip) && (clip.width * clip.height > 1920 * 1088 || (clip.file.size * 8) / clip.duration > 40_000_000)

/** The name of the copy of a video in the store, whether it was made or not. */
export function copyName(clip: Media) {
  const key = canCopy(clip) && knownKey(clip.file)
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
