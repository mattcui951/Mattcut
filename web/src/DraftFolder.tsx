import { FolderOpen } from 'lucide-react'
import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import type { Draft, Project } from './project'
import {
  chooseDraftFolder,
  DraftQueue,
  folderPermission,
  LinkedFileError,
  missingCopies,
  readDraftFolder,
  reconnectFolder,
  saveDraftFolder,
  supportsDraftFolder,
  type DraftFolder,
  type Moved,
} from './draft-folder'
import './draft-folder.css'

const movedStatus: Record<Moved, string> = {
  changed: 'The file in the folder was changed elsewhere, so MattCut kept it and now saves to a new file.',
  unknown:
    'MattCut cannot tell whether the file in the folder was changed elsewhere, so it kept it and now saves to a new file.',
}

const copySaved = 'Draft saved to folder.'
const isMoved = (status: string) => Object.values(movedStatus).includes(status)
const none: ReadonlySet<string> = new Set()
/** Without access to the folder, and in every other case. */
const noCopies = 'No copies reach your drafts folder. Click the project name to see why.'
const copyMissing = 'A copy is missing in your drafts folder. Click the project name to see why.'

/** While the panel is `shown`, it tells about trouble itself, so the notice does not. `drafts` are the projects as the dialog lists them. */
export function useDraftFolder(
  p: Project,
  ready: boolean,
  shown: boolean,
  drafts: Draft[],
  say: (change: (notice: string) => string) => void,
) {
  const [folder, setFolder] = useState<DraftFolder | null>(null)
  /** MattCut has access to the folder. */
  const [connected, setConnected] = useState(false)
  /** The projects whose newest copy is missing, and the word for it. */
  const [{ missing, word }, setCopies] = useState<Pick<DraftQueue, 'missing' | 'word'>>({ missing: [], word: 'Connected' })
  /** MattCut has no access to the folder. */
  const [noAccess, setNoAccess] = useState(false)
  /** Lasts until no copy is missing any more. */
  const trouble = noAccess || (connected && missing.length > 0)
  /** The notice about the present trouble was shown. */
  const told = useRef(false)
  const [loading, setLoading] = useState(true)
  const [busy, setBusy] = useState(false)
  const [status, setStatus] = useState('')
  /** The clips of the open project whose linked files the last copy could not read. */
  const [unreadable, setUnreadable] = useState(none)
  /** The project that was queued last, which is the open one while MattCut writes. */
  const previousId = useRef(p.id)
  const supported = supportsDraftFolder()
  const [queue] = useState(() => {
    const queue = new DraftQueue(
      (moved, id) => {
        if (id === previousId.current) setUnreadable(none)
        setStatus((shown) => (moved ? movedStatus[moved] : isMoved(shown) ? shown : copySaved))
      },
      (error, denied, id) => {
        if (id === previousId.current && error instanceof LinkedFileError) setUnreadable(new Set(error.clips))
        if (denied) {
          setConnected(false)
          setNoAccess(true)
        }
        setStatus((shown) => (denied ? 'Folder access expired. Reconnect to resume.' : isMoved(shown) ? shown : ''))
      },
    )
    queue.changed = () => {
      const { missing, word } = queue
      // Every edit comes here, and mostly nothing is new.
      setCopies((old) =>
        old.word === word && old.missing.length === missing.length && old.missing.every((one, i) => one === missing[i]) ? old : { missing, word },
      )
    }
    return queue
  })
  const updates = useRef<BroadcastChannel | null>(null)

  useEffect(() => {
    if (!supported) return
    let mounted = true
    const channel = new BroadcastChannel('mattcut-draft-folder')
    updates.current = channel
    channel.onmessage = () => {
      queue.stop()
      setConnected(false)
      setNoAccess(false)
      setFolder(null)
      setStatus('Folder settings changed in another tab. Folder saves here are paused.')
    }
    void (async () => {
      try {
        await queue.load().catch(() => {})
        queue.changed()
        const saved = await readDraftFolder()
        if (!saved || !mounted) return
        setFolder(saved)
        const permission = await folderPermission(saved)
        if (!mounted) return
        setConnected(permission === 'granted')
        setNoAccess(permission !== 'granted')
      } catch {
        if (mounted) setStatus('Could not load the saved folder. Choose a folder to try again.')
      } finally {
        if (mounted) setLoading(false)
      }
    })()
    return () => {
      mounted = false
      channel.close()
      updates.current = null
      queue.stop()
    }
  }, [supported])

  // Without the folder no copy would tell that the files are back.
  useLayoutEffect(() => setUnreadable(none), [p.id, connected])

  // Before the browser paints, so that the word is never one from before the project was queued.
  useLayoutEffect(() => {
    if (!ready || !connected || !folder) return
    queue.start(folder)
    queue.add(p, previousId.current !== p.id)
    previousId.current = p.id
  }, [p, ready, connected, folder])

  useEffect(() => {
    // The open project is no deleted one, also when the list is older.
    for (const { id, deleted } of drafts) if (deleted && id !== p.id) queue.forget(id)
    queue.changed()
  }, [drafts])

  useEffect(() => {
    if (shown) say((notice) => notice.replace(noCopies, '').replace(copyMissing, '').trim())
    if (!trouble) told.current = false
    // Not before the first project is open, because opening one clears the notice.
    // The queue already knows about a write that began with this very change.
    if (!ready || shown || !trouble || queue.word === 'Saving…' || told.current) return
    told.current = true
    const why = noAccess ? noCopies : copyMissing
    say((notice) => (notice ? notice + (/[.?!]$/.test(notice) ? ' ' : '. ') + why : why))
  }, [ready, shown, trouble, word])

  async function changeFolder() {
    setBusy(true)
    try {
      const directory = await chooseDraftFolder()
      const same = folder && (await folder.directory.isSameEntry(directory))
      const next = { id: same ? folder.id : crypto.randomUUID(), directory }
      const granted = (await folderPermission(next)) === 'granted'
      await saveDraftFolder(next)
      updates.current?.postMessage('changed')
      queue.stop()
      queue.justChosen = true
      setFolder(next)
      setConnected(granted)
      setNoAccess(!granted)
      setStatus(granted ? '' : 'Folder access was not granted.')
    } catch (error) {
      if (!(error instanceof DOMException) || error.name !== 'AbortError') {
        setStatus('Could not use that folder. Choose a writable folder and try again.')
      }
    } finally {
      setBusy(false)
    }
  }

  async function reconnect() {
    if (!folder) return
    setBusy(true)
    try {
      const permission = await reconnectFolder(folder)
      setConnected(permission === 'granted')
      queue.reconnected = permission === 'granted'
      setNoAccess(permission !== 'granted')
      setStatus(permission === 'granted' ? '' : 'Folder access was not granted.')
    } catch {
      setStatus('Could not reconnect. Choose the drafts folder again.')
    } finally {
      setBusy(false)
    }
  }

  async function stop() {
    setBusy(true)
    try {
      await saveDraftFolder(null)
      updates.current?.postMessage('stopped')
      queue.stop()
      setFolder(null)
      setConnected(false)
      setNoAccess(false)
      setStatus('Folder saving stopped. Existing files are still in the folder.')
      // Last, because an edit during a wait before this would start the queue again.
      await queue.forgetWaiting()
    } catch {
      setStatus('Could not stop folder saving. Try again.')
    } finally {
      setBusy(false)
    }
  }

  const failed = connected && word === 'Not saving'
  const named = missing.map((one) => ({ ...one, name: one.id === p.id ? p.name : (drafts.find(({ id }) => id === one.id)?.name ?? one.name) }))
  const ownStatus = connected && (missing.length > 0 || word === 'Saving…') && status === copySaved ? '' : status
  const text = failed ? `${missingCopies(named)} ${ownStatus}`.trim() : ownStatus
  const panel = (
    <section className="draft-folder" aria-label="Drafts folder">
      <h3>Drafts folder</h3>
      {supported ? (
        <p>Keep a local .mattcut copy of this and future drafts. Each copy includes all original media.</p>
      ) : (
        <p>Use desktop Chrome to save draft copies to a folder. Browser drafts are saved here.</p>
      )}
      {folder && (
        <div className="draft-folder-path">
          <FolderOpen size={14} aria-hidden="true" />
          <strong title={folder.directory.name}>{folder.directory.name}</strong>
          <span className={connected && !failed ? undefined : 'draft-folder-trouble'}>
            {connected ? word : 'Access needed'}
          </span>
        </div>
      )}
      {supported && (
        <div className="draft-folder-actions">
          <button
            type="button"
            className="soft"
            disabled={busy || loading}
            onClick={() => void changeFolder()}
          >
            {folder ? 'Change folder' : 'Choose drafts folder'}
          </button>
          {folder && !connected && (
            <button type="button" className="soft" disabled={busy} onClick={() => void reconnect()}>
              Reconnect
            </button>
          )}
          {folder && (
            <button type="button" disabled={busy} onClick={() => void stop()}>
              Stop folder saves
            </button>
          )}
          {failed && (
            <button type="button" disabled={busy} onClick={() => queue.retry(p)}>
              Retry save
            </button>
          )}
        </div>
      )}
      {text && (
        <p className="draft-folder-status" role="status">
          {text}
        </p>
      )}
    </section>
  )
  /** These clips have their files again. */
  const relinked = (clips: ReadonlyMap<string, unknown>) =>
    setUnreadable((ids) => new Set([...ids].filter((id) => !clips.has(id))))
  return { panel, connected, unreadable, relinked }
}
