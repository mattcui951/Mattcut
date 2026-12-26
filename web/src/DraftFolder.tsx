import { FolderOpen } from 'lucide-react'
import { useEffect, useRef, useState } from 'react'
import type { Project } from './project'
import {
  chooseDraftFolder,
  DraftQueue,
  folderPermission,
  readDraftFolder,
  reconnectFolder,
  saveDraftFolder,
  saveProblem,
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

const noCopies = 'No copies reach your drafts folder. Click the project name to see why.'

/** While the panel is `shown`, it tells about trouble itself, so the notice does not. */
export function useDraftFolder(
  p: Project,
  ready: boolean,
  shown: boolean,
  say: (change: (notice: string) => string) => void,
) {
  const [folder, setFolder] = useState<DraftFolder | null>(null)
  /** MattCut has access to the folder. */
  const [connected, setConnected] = useState(false)
  /** The last write failed although MattCut has access. */
  const [failed, setFailed] = useState(false)
  /** No copies arrive since the last one that was saved. */
  const [trouble, setTrouble] = useState(false)
  /** The notice about the present trouble was shown. */
  const told = useRef(false)
  const [loading, setLoading] = useState(true)
  const [busy, setBusy] = useState(false)
  const [status, setStatus] = useState('')
  const supported = supportsDraftFolder()
  const [queue] = useState(
    () =>
      new DraftQueue(
        (moved) => {
          setFailed(false)
          setTrouble(false)
          setStatus((shown) =>
            moved ? movedStatus[moved] : Object.values(movedStatus).includes(shown) ? shown : 'Draft saved to folder.',
          )
        },
        (error, denied) => {
          if (denied) setConnected(false)
          setFailed(!denied)
          setTrouble(true)
          setStatus(
            denied ? 'Folder access expired. Reconnect to resume.' : `Folder save failed. ${saveProblem(error)}`.trim(),
          )
        },
      ),
  )
  const previousId = useRef(p.id)
  const updates = useRef<BroadcastChannel | null>(null)

  useEffect(() => {
    if (!supported) return
    let mounted = true
    const channel = new BroadcastChannel('mattcut-draft-folder')
    updates.current = channel
    channel.onmessage = () => {
      queue.stop()
      setConnected(false)
      setTrouble(false)
      setFolder(null)
      setStatus('Folder settings changed in another tab. Folder saves here are paused.')
    }
    void (async () => {
      try {
        const saved = await readDraftFolder()
        if (!saved || !mounted) return
        setFolder(saved)
        const permission = await folderPermission(saved)
        if (!mounted) return
        setConnected(permission === 'granted')
        setTrouble(permission !== 'granted')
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

  useEffect(() => {
    if (!ready || !connected || !folder) return
    queue.start(folder)
    queue.add(p, previousId.current !== p.id)
    previousId.current = p.id
  }, [p, ready, connected, folder])

  useEffect(() => {
    if (shown) say((notice) => notice.replace(noCopies, '').trim())
    if (!trouble) told.current = false
    // Not before the first project is open, because opening one clears the notice.
    if (!ready || shown || !trouble || told.current) return
    told.current = true
    say((notice) => (notice ? notice + (/[.?!]$/.test(notice) ? ' ' : '. ') + noCopies : noCopies))
  }, [ready, shown, trouble])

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
      setFailed(false)
      setTrouble(!granted)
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
      setTrouble(permission !== 'granted')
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
      setTrouble(false)
      setStatus('Folder saving stopped. Existing files are still in the folder.')
    } catch {
      setStatus('Could not stop folder saving. Try again.')
    } finally {
      setBusy(false)
    }
  }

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
            {!connected ? 'Access needed' : failed ? 'Not saving' : 'Connected'}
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
          {connected && failed && (
            <button type="button" disabled={busy} onClick={() => queue.add(p, true)}>
              Retry save
            </button>
          )}
        </div>
      )}
      {status && (
        <p className="draft-folder-status" role="status">
          {status}
        </p>
      )}
    </section>
  )
  return { panel, connected }
}
