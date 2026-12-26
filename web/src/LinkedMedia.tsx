import { FolderSearch, Link2 } from 'lucide-react'
import { useLayoutEffect, useRef, useState } from 'react'
import type { Media, Project } from './project'
import {
  acceptLinkedFile,
  canRequestLinkedAccess,
  findLinkedFiles,
  importLinkedFiles,
  isMissing,
  loadLinkedFile,
  mediaPicker,
  restoreLinkedAccess,
  type LinkCandidate,
} from './links'
import './linked.css'

type Props = {
  p: Project
  report: (message: string) => void
  /** Opens the list of files that could not be added. */
  fail: (problems: string[]) => void
  add: (items: Media[]) => void
  edit: (p: Project) => boolean
  /** Clips that count as missing although the project does not say so. */
  unreadable: ReadonlySet<string>
  relinked: (clips: ReadonlyMap<string, Media>) => void
}

function cancelled(error: unknown) {
  return error instanceof DOMException && error.name === 'AbortError'
}

function message(error: unknown, fallback: string) {
  return error instanceof Error ? error.message : fallback
}

export function LinkedMedia(props: Props) {
  if (!mediaPicker().showOpenFilePicker) return null
  return <LinkedControls key={props.p.id} {...props} />
}

function LinkedControls(props: Props) {
  const latest = useRef<Props | null>(null)
  const scan = useRef<AbortController | null>(null)
  const [busy, setBusy] = useState('')
  const [status, setStatus] = useState('')
  const [review, setReview] = useState<Map<string, LinkCandidate[]> | null>(null)
  const [chosen, setChosen] = useState<Record<string, string>>({})
  const missing = props.p.clips.filter((clip) => isMissing(clip, props.unreadable))
  const linked = props.p.clips.filter((clip) => clip.linked).length

  useLayoutEffect(() => {
    latest.current = props
    return () => {
      latest.current = null
    }
  }, [props])
  useLayoutEffect(() => () => scan.current?.abort(), [])
  // Next to missing files this would sound as if all were well. The other messages stay.
  useLayoutEffect(() => {
    if (missing.length) setStatus((shown) => (/^Linked \d+ files?\.$/.test(shown) ? '' : shown))
  }, [missing.length, status])

  async function link() {
    setBusy('link')
    setStatus('')
    const added: Media[] = []
    const failed: string[] = [], problems: string[] = []
    try {
      for (const handle of await importLinkedFiles()) {
        if (!latest.current) break
        try {
          const { media, problem } = await loadLinkedFile(handle)
          if (media) added.push(media)
          if (problem) problems.push(problem)
        } catch {
          failed.push(handle.name)
        }
      }
      if (latest.current) {
        if (added.length) latest.current.add(added)
        if (problems.length) latest.current.fail(problems)
        if (failed.length) setStatus(`Could not open ${failed.join(', ')}.`)
        else if (added.length) setStatus(`Linked ${added.length} ${added.length === 1 ? 'file' : 'files'}.`)
      } else {
        added.forEach((clip) => URL.revokeObjectURL(clip.url))
      }
    } catch (error) {
      if (latest.current && !cancelled(error)) setStatus(message(error, 'Could not link these files.'))
    } finally {
      if (latest.current) setBusy('')
    }
  }

  function update(recovered: Media[], originals: Media[]) {
    const current = latest.current
    const available = new Set(
      current?.p.clips.filter((clip) => isMissing(clip, current.unreadable) && originals.includes(clip)).map((clip) => clip.id),
    )
    const replacements = new Map<string, Media>()
    for (const clip of recovered) {
      if (available.has(clip.id)) replacements.set(clip.id, clip)
      else URL.revokeObjectURL(clip.url)
    }
    if (current && replacements.size) {
      if (current.edit({ ...current.p, clips: current.p.clips.map((clip) => replacements.get(clip.id) ?? clip) }))
        current.relinked(replacements)
      current.report(`Restored ${replacements.size} linked ${replacements.size === 1 ? 'file' : 'files'}.`)
    }
    return replacements.size
  }

  async function restore(clip: Media) {
    setBusy('restore')
    setStatus('')
    try {
      const result = await restoreLinkedAccess(clip)
      if (result.offline && latest.current) {
        setStatus(`${clip.name} is missing or has changed. Choose the folder containing the original.`)
      } else if (!result.offline) {
        update([result], [clip])
      }
    } catch (error) {
      if (latest.current && !cancelled(error)) setStatus(message(error, 'Could not restore access.'))
    } finally {
      if (latest.current) setBusy('')
    }
  }

  async function search() {
    setBusy('scan')
    setStatus('')
    setReview(null)
    setChosen({})
    const controller = new AbortController()
    scan.current = controller
    try {
      const found = await findLinkedFiles(missing, controller.signal)
      if (latest.current && !controller.signal.aborted) {
        if (found.size) setReview(found)
        else setStatus('No originals matched in that folder.')
      }
    } catch (error) {
      if (latest.current && !cancelled(error)) setStatus(message(error, 'Could not open the folder.'))
    } finally {
      scan.current = null
      if (latest.current) setBusy('')
    }
  }

  function selectedPath(clip: Media) {
    const candidates = review?.get(clip.id) ?? []
    return chosen[clip.id] ?? (candidates.length === 1 ? candidates[0].path : '')
  }

  async function apply() {
    setBusy('apply')
    setStatus('')
    const originals: Media[] = []
    const recovered: Media[] = []
    for (const clip of missing) {
      const candidate = review?.get(clip.id)?.find(({ path }) => path === selectedPath(clip))
      if (!candidate || !latest.current) continue
      originals.push(clip)
      const result = await acceptLinkedFile(clip, candidate.handle)
      if (!result.offline) recovered.push(result)
    }
    const count = update(recovered, originals)
    if (latest.current) {
      if (count < originals.length)
        setStatus('Some files changed or became unavailable. Search again for those originals.')
      setReview(null)
      setBusy('')
    }
  }

  return (
    <details className="linked-media" open={missing.length ? true : undefined}>
      <summary>
        <Link2 size={14} aria-hidden="true" /> Linked media
        {missing.length > 0 && <span className="linked-missing">{missing.length} missing</span>}
        {!missing.length && linked > 0 && <span className="linked-count">{linked}</span>}
      </summary>
      <p>Import copies your files into the draft. Linking keeps them in their original location.</p>
      <div className="linked-actions">
        <button type="button" className="soft" disabled={!!busy} onClick={() => void link()}>
          {busy === 'link' ? 'Linking…' : 'Link files'}
        </button>
        {missing.length > 0 && mediaPicker().showDirectoryPicker && (
          <button type="button" className="soft" disabled={!!busy} onClick={() => void search()}>
            <FolderSearch size={14} aria-hidden="true" /> {busy === 'scan' ? 'Searching…' : 'Relink folder'}
          </button>
        )}
        {busy === 'scan' && (
          <button type="button" onClick={() => scan.current?.abort()}>
            Stop search
          </button>
        )}
      </div>
      {missing.length > 0 && !review && (
        <ul className="linked-items">
          {missing.map((clip) => (
            <li key={clip.id}>
              <span title={clip.name}>{clip.name}</span>
              {canRequestLinkedAccess(clip) && (
                <button
                  type="button"
                  disabled={!!busy}
                  onClick={() => void restore(clip)}
                  aria-label={`Restore access to ${clip.name}`}
                >
                  Restore access
                </button>
              )}
            </li>
          ))}
        </ul>
      )}
      {review && (
        <div className="linked-review">
          <strong>Review folder matches</strong>
          {missing.map((clip) => {
            const candidates = review.get(clip.id) ?? []
            return (
              <label className="linked-match" key={clip.id}>
                <span title={clip.name}>{clip.name}</span>
                {candidates.length > 0 ? (
                  <select
                    aria-label={`Folder match for ${clip.name}`}
                    value={selectedPath(clip)}
                    disabled={!!busy}
                    onChange={(event) => setChosen({ ...chosen, [clip.id]: event.currentTarget.value })}
                  >
                    <option value="">
                      {candidates.length > 1 ? 'Choose a matching path' : 'Skip this file'}
                    </option>
                    {candidates.map(({ path }) => (
                      <option key={path} value={path}>
                        {path}
                      </option>
                    ))}
                  </select>
                ) : (
                  <small>No matching original</small>
                )}
              </label>
            )
          })}
          <div className="linked-actions">
            <button
              type="button"
              className="primary"
              disabled={!!busy || !missing.some(selectedPath)}
              onClick={() => void apply()}
            >
              {busy === 'apply' ? 'Relinking…' : 'Relink selected files'}
            </button>
            <button type="button" disabled={!!busy} onClick={() => setReview(null)}>
              Cancel
            </button>
          </div>
        </div>
      )}
      {status && (
        <p className="linked-status" role="status">
          {status}
        </p>
      )}
    </details>
  )
}
