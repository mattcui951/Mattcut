import { FolderOpen } from 'lucide-react'
import { useEffect, useRef, useState } from 'react'
import type { Project } from './project'
import {
  chooseDraftFolder,
  folderPermission,
  readDraftFolder,
  reconnectFolder,
  saveDraftFolder,
  saveProblem,
  supportsDraftFolder,
  writeDraft,
  type DraftFolder,
} from './draft-folder'
import { isDesktop } from './popover'
import './draft-folder.css'

const movedStatus = 'The file in the folder was changed elsewhere, so MattCut kept it and now saves to a new file.'

/** Waits for a click or a key press after which the browser lets the page ask for access. */
const press = (signal: AbortSignal) =>
  new Promise<void>((done) => {
    const pressed = () => navigator.userActivation.isActive && done()
    for (const type of ['click', 'keydown']) window.addEventListener(type, pressed, { capture: true, signal })
  })

export function useDraftFolder(p: Project, ready: boolean, say: (message: string) => void) {
  const [folder, setFolder] = useState<DraftFolder | null>(null)
  /** MattCut has access to the folder. */
  const [connected, setConnected] = useState(false)
  /** The last write failed although MattCut has access. */
  const [failed, setFailed] = useState(false)
  /** No copies arrive since the last one that was saved. */
  const [trouble, setTrouble] = useState(false)
  const [loading, setLoading] = useState(true)
  const [busy, setBusy] = useState(false)
  const [status, setStatus] = useState('')
  const supported = supportsDraftFolder()
  const queue = useRef(new Map<string, Project>())
  const timer = useRef<number | undefined>(undefined)
  const active = useRef<{ folder: DraftFolder; controller: AbortController } | null>(null)
  const writing = useRef(false)
  const previousId = useRef(p.id)
  const updates = useRef<BroadcastChannel | null>(null)

  function disconnect() {
    window.clearTimeout(timer.current)
    active.current?.controller.abort()
    active.current = null
    queue.current.clear()
  }

  useEffect(() => {
    if (!supported) return
    let mounted = true
    const waiting = new AbortController()
    const channel = new BroadcastChannel('mattcut-draft-folder')
    updates.current = channel
    channel.onmessage = () => {
      disconnect()
      setConnected(false)
      setFolder(null)
      setStatus('Folder settings changed in another tab. Folder saves here are paused.')
    }
    void (async () => {
      try {
        const saved = await readDraftFolder()
        if (!saved || !mounted) return
        setFolder(saved)
        let permission = await folderPermission(saved)
        if (isDesktop && permission === 'prompt') {
          await press(waiting.signal)
          waiting.abort()
          permission = await reconnectFolder(saved).catch(() => 'denied' as const)
          if (mounted && permission !== 'granted') setStatus('Folder access was not granted.')
        }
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
      waiting.abort()
      channel.close()
      updates.current = null
      disconnect()
    }
  }, [supported])

  async function flush() {
    if (writing.current) return
    writing.current = true
    try {
      while (active.current && queue.current.size) {
        const target = active.current
        const [id, project] = queue.current.entries().next().value!
        queue.current.delete(id)
        try {
          const moved = await writeDraft(target.folder, project, target.controller.signal)
          if (active.current !== target) continue
          setFailed(false)
          setTrouble(false)
          setStatus((shown) => (moved || shown === movedStatus ? movedStatus : 'Draft saved to folder.'))
        } catch (error) {
          const denied =
            error instanceof DOMException &&
            error.name === 'NotAllowedError' &&
            (await folderPermission(target.folder).catch(() => 'denied')) !== 'granted'
          if (active.current !== target) continue
          if (denied) {
            disconnect()
            setConnected(false)
          }
          setFailed(!denied)
          setTrouble(true)
          setStatus(
            denied
              ? 'Folder access expired. Reconnect to resume.'
              : `Folder save failed. ${saveProblem(error)}`.trim(),
          )
        }
      }
    } finally {
      writing.current = false
    }
  }

  useEffect(() => {
    if (!ready || !connected || !folder) return
    if (active.current?.folder !== folder) {
      disconnect()
      active.current = { folder, controller: new AbortController() }
    }
    window.clearTimeout(timer.current)
    const switched = previousId.current !== p.id
    previousId.current = p.id
    queue.current.set(p.id, p)
    if (switched) void flush()
    else timer.current = window.setTimeout(() => void flush(), 650)
  }, [p, ready, connected, folder])

  useEffect(() => {
    // Not before the first project is open, because opening one clears the notice.
    if (ready && trouble) say('No copies are being saved to your drafts folder. Open Projects to see why.')
  }, [ready, trouble])

  async function changeFolder() {
    setBusy(true)
    try {
      const directory = await chooseDraftFolder()
      const same = folder && (await folder.directory.isSameEntry(directory))
      const next = { id: same ? folder.id : crypto.randomUUID(), directory }
      const granted = (await folderPermission(next)) === 'granted'
      await saveDraftFolder(next)
      updates.current?.postMessage('changed')
      disconnect()
      setFolder(next)
      setConnected(granted)
      setFailed(false)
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
      disconnect()
      setFolder(null)
      setConnected(false)
      setStatus('Folder saving stopped. Existing files are still in the folder.')
    } catch {
      setStatus('Could not stop folder saving. Try again.')
    } finally {
      setBusy(false)
    }
  }

  const retry = () => {
    queue.current.set(p.id, p)
    void flush()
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
          <span>{!connected ? 'Access needed' : failed ? 'Not saving' : 'Connected'}</span>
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
            <button type="button" disabled={busy} onClick={retry}>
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
