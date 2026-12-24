import { Download, Monitor, Square, Video } from 'lucide-react'
import { useEffect, useRef, useState, type MouseEvent } from 'react'
import {
  captureError,
  deviceConstraints,
  openCapture,
  recordingFile,
  startRecorder,
  stopStream,
  type CaptureOptions,
} from './capture-engine'
import { pauseJobs } from './cache'
import './capture.css'

type Props = { add: (files: File[]) => void | Promise<void>; pause: () => void }
type Stage = 'setup' | 'permission' | 'countdown' | 'recording' | 'finishing' | 'review'
type Session = { controller: AbortController; timer?: number; recorder?: MediaRecorder }
type PickerWindow = Window & {
  showSaveFilePicker?: (options: {
    suggestedName: string
    types: { description: string; accept: Record<string, string[]> }[]
  }) => Promise<FileSystemFileHandle>
}

export function Capture({ add, pause }: Props) {
  const dialog = useRef<HTMLDialogElement>(null)
  const live = useRef<HTMLVideoElement>(null)
  const stageButton = useRef<HTMLButtonElement>(null)
  const session = useRef<Session | null>(null)
  const mounted = useRef(false)
  const discovery = useRef(0)
  const [options, setOptions] = useState<CaptureOptions>({
    mode: 'screen',
    camera: '',
    microphone: '',
    mic: false,
    system: false,
  })
  const [stage, setStage] = useState<Stage>('setup')
  const [devices, setDevices] = useState<MediaDeviceInfo[]>([])
  const [stream, setStream] = useState<MediaStream | null>(null)
  const [take, setTake] = useState<File | null>(null)
  const [takeUrl, setTakeUrl] = useState('')
  const [clock, setClock] = useState(0)
  const [issue, setIssue] = useState('')
  const [notice, setNotice] = useState('')
  const [working, setWorking] = useState('')
  const [reviewError, setReviewError] = useState(false)
  const busy = stage === 'countdown' || stage === 'recording' || stage === 'finishing'
  useEffect(() => {
    pauseJobs('recording', busy)
    return () => pauseJobs('recording', false)
  }, [busy])
  const media = navigator.mediaDevices
  const recorderAvailable = typeof MediaRecorder !== 'undefined'
  const screenAvailable = recorderAvailable && typeof media?.getDisplayMedia === 'function'
  const cameraAvailable = recorderAvailable && typeof media?.getUserMedia === 'function'
  const bothAvailable =
    screenAvailable && cameraAvailable && typeof HTMLCanvasElement.prototype.captureStream === 'function'
  const needCamera = options.mode !== 'screen'
  const inputs = devices.filter(
    (device) => device.deviceId && (device.kind === 'videoinput' || device.kind === 'audioinput'),
  )

  function release(current: Session) {
    window.clearInterval(current.timer)
    current.controller.abort()
    if (session.current === current) session.current = null
  }

  async function refreshDevices() {
    const list = await media?.enumerateDevices?.().catch(() => [])
    if (mounted.current && list) setDevices(list)
  }

  useEffect(() => {
    mounted.current = true
    media?.addEventListener('devicechange', refreshDevices)
    return () => {
      mounted.current = false
      discovery.current++
      media?.removeEventListener('devicechange', refreshDevices)
      if (session.current) release(session.current)
    }
  }, [media])

  useEffect(() => {
    if (!live.current) return
    const video = live.current
    video.srcObject = stream
    return () => {
      video.srcObject = null
    }
  }, [stream])

  useEffect(() => {
    if (dialog.current?.open) (stageButton.current ?? dialog.current).focus({ preventScroll: true })
  }, [stage])

  useEffect(() => {
    if (!take) {
      setTakeUrl('')
      return
    }
    const url = URL.createObjectURL(take)
    setTakeUrl(url)
    return () => URL.revokeObjectURL(url)
  }, [take])

  function reset() {
    discovery.current++
    if (session.current) release(session.current)
    setClock(0)
    setTake(null)
    setStream(null)
    setStage('setup')
    setWorking('')
    setIssue('')
    setNotice('')
    setReviewError(false)
  }

  function close() {
    reset()
    dialog.current?.close()
  }

  function show() {
    pause()
    if (!screenAvailable && cameraAvailable) setOptions((previous) => ({ ...previous, mode: 'camera' }))
    dialog.current?.showModal()
    if (!stageButton.current?.disabled) stageButton.current?.focus()
    void refreshDevices()
  }

  async function enableDevices() {
    const token = ++discovery.current
    const current = () => mounted.current && token === discovery.current
    setIssue('')
    setWorking('devices')
    try {
      const permission = await media.getUserMedia(deviceConstraints(options))
      try {
        if (current()) await refreshDevices()
      } finally {
        stopStream(permission)
      }
    } catch (error) {
      if (current())
        setIssue(
          captureError(
            error,
            needCamera && options.mic ? 'camera and microphone' : needCamera ? 'camera' : 'microphone',
          ),
        )
    } finally {
      if (current()) setWorking('')
    }
  }

  function stop() {
    const current = session.current
    const recorder = current?.recorder
    if (!current) return
    if (recorder) {
      window.clearInterval(current.timer)
      if (recorder.state !== 'inactive') recorder.stop()
      current.controller.abort()
      setStream(null)
      setStage('finishing')
    } else {
      reset()
      setIssue('A capture source ended before recording started. Try again.')
    }
  }

  async function start() {
    if (session.current) return
    const current: Session = { controller: new AbortController() }
    session.current = current
    setIssue('')
    setNotice('')
    setStage('permission')
    const fail = (error: unknown) => {
      if (session.current !== current) return
      reset()
      setIssue(error instanceof Error ? error.message : 'Could not record this take. Try again.')
    }
    try {
      const capture = await openCapture(options, current.controller.signal)
      current.controller.signal.throwIfAborted()
      for (const track of capture.sources) {
        track.addEventListener('ended', stop, { once: true, signal: current.controller.signal })
      }
      if (capture.sources.some((track) => track.readyState === 'ended')) {
        stop()
        return
      }
      setStream(capture.stream)
      setNotice(capture.audioStatus)
      setClock(3)
      setStage('countdown')
      const deadline = performance.now() + 3000
      const chunks: Blob[] = []
      current.timer = window.setInterval(() => {
        const remaining = Math.ceil((deadline - performance.now()) / 1000)
        if (remaining > 0) {
          setClock(remaining)
          return
        }
        window.clearInterval(current.timer)
        try {
          current.recorder = startRecorder(
            capture.stream,
            (event) => {
              if (event.data.size) chunks.push(event.data)
            },
            async () => {
              if (session.current !== current) return
              window.clearInterval(current.timer)
              current.controller.abort()
              setStream(null)
              setStage('finishing')
              try {
                const file = await recordingFile(chunks, current.recorder?.mimeType ?? '', options.mode)
                if (session.current !== current) return
                session.current = null
                setTake(file)
                setStage('review')
              } catch (error) {
                fail(error)
              }
            },
            () =>
              fail(new Error('The browser stopped encoding this recording. Try another source or browser.')),
          )
          const started = performance.now()
          setClock(0)
          setStage('recording')
          current.timer = window.setInterval(
            () => setClock(Math.floor((performance.now() - started) / 1000)),
            250,
          )
        } catch (error) {
          fail(error)
        }
      }, 50)
    } catch (error) {
      fail(error)
    }
  }

  async function save() {
    if (!take) return
    const picker = (window as PickerWindow).showSaveFilePicker
    if (!picker) return
    let writer: FileSystemWritableFileStream | undefined
    setIssue('')
    setWorking('save')
    try {
      const extension = take.type === 'video/webm' ? '.webm' : '.mp4'
      const handle = await picker.call(window, {
        suggestedName: take.name,
        types: [{ description: 'Video recording', accept: { [take.type]: [extension] } }],
      })
      writer = await handle.createWritable()
      await writer.write(take)
      await writer.close()
      if (mounted.current) setNotice(`Saved ${handle.name}.`)
    } catch (error) {
      await writer?.abort().catch(() => undefined)
      if (mounted.current && !(error instanceof DOMException && error.name === 'AbortError' && !writer)) {
        setIssue('Could not save to this destination. Choose another folder or use Download.')
      }
    } finally {
      if (mounted.current) setWorking('')
    }
  }

  async function importTake() {
    if (!take || working) return
    setIssue('')
    setWorking('import')
    try {
      await add([take])
      if (mounted.current) close()
    } catch {
      if (mounted.current) {
        setWorking('')
        setIssue('Could not import this take. Download a copy or try importing again.')
      }
    }
  }

  function download(event: MouseEvent<HTMLAnchorElement>) {
    if (working || !takeUrl) event.preventDefault()
  }

  const isLive = stage === 'countdown' || stage === 'recording'
  const modeAvailable =
    options.mode === 'screen' ? screenAvailable : options.mode === 'camera' ? cameraAvailable : bothAvailable
  const devicePicker = (kind: 'camera' | 'microphone') => {
    const list = inputs.filter((device) => device.kind === (kind === 'camera' ? 'videoinput' : 'audioinput'))
    const label = kind === 'camera' ? 'Camera' : 'Microphone'
    return (
      <label className="capture-field">
        {label} input
        <select
          value={options[kind]}
          onChange={(event) => setOptions({ ...options, [kind]: event.target.value })}
        >
          <option value="">Default {kind}</option>
          {options[kind] && !list.some((device) => device.deviceId === options[kind]) && (
            <option value={options[kind]}>Previous {kind} (unavailable)</option>
          )}
          {list.map(({ deviceId, label: name }, index) => (
            <option key={deviceId} value={deviceId}>
              {name || `${label} ${index + 1}`}
            </option>
          ))}
        </select>
      </label>
    )
  }

  return (
    <>
      <div className="capture-library">
        <button type="button" onClick={show}>
          <Video size={15} /> Record media
        </button>
      </div>
      <dialog
        ref={dialog}
        className="capture-dialog"
        aria-labelledby="capture-title"
        onKeyDown={(event) => event.stopPropagation()}
        onCancel={(event) => {
          event.preventDefault()
          if (working !== '' && working !== 'devices') return
          if (stage === 'recording') stop()
          else if (stage !== 'finishing') close()
        }}
      >
        <header className="capture-header">
          <h2 id="capture-title">{stage === 'review' ? 'Review recording' : 'Record media'}</h2>
          {stage === 'recording' && (
            <span className="capture-live">
              Recording{' '}
              <time>
                {Math.floor(clock / 60)}:{String(clock % 60).padStart(2, '0')}
              </time>
            </span>
          )}
        </header>

        {stage === 'setup' && (
          <div className="capture-setup">
            <fieldset disabled={working === 'devices'}>
              <legend>Video source</legend>
              <div className="capture-modes">
                {(
                  [
                    ['screen', 'Screen', Monitor, screenAvailable],
                    ['camera', 'Camera', Video, cameraAvailable],
                    ['both', 'Screen + camera', Video, bothAvailable],
                  ] as const
                ).map(([mode, label, Icon, available]) => (
                  <label key={mode}>
                    <input
                      type="radio"
                      name="capture-mode"
                      checked={options.mode === mode}
                      disabled={!available}
                      onChange={() => {
                        setOptions({ ...options, mode })
                        setIssue('')
                      }}
                    />
                    <span>
                      <Icon size={16} />
                      {label}
                    </span>
                  </label>
                ))}
              </div>
            </fieldset>
            <p>
              {!modeAvailable
                ? 'This capture mode is unavailable in this browser. Recording requires a supported browser and a secure connection.'
                : options.mode !== 'camera'
                  ? 'Choose a tab, window, or full display in the browser’s sharing picker.'
                  : 'The browser may ask for access to your camera.'}
            </p>
            {modeAvailable && (
              <fieldset className="capture-inputs" disabled={working === 'devices'}>
                <legend className="capture-visually-hidden">Capture inputs</legend>
                <div className="capture-toggles">
                  <label>
                    <input
                      type="checkbox"
                      checked={options.mic}
                      disabled={!cameraAvailable}
                      onChange={(event) => setOptions({ ...options, mic: event.target.checked })}
                    />{' '}
                    Microphone
                  </label>
                  {options.mode !== 'camera' && (
                    <label>
                      <input
                        type="checkbox"
                        checked={options.system}
                        onChange={(event) => setOptions({ ...options, system: event.target.checked })}
                      />{' '}
                      Shared audio
                    </label>
                  )}
                </div>
                {(needCamera || options.mic) && (
                  <div className="capture-devices">
                    {needCamera && devicePicker('camera')}
                    {options.mic && devicePicker('microphone')}
                  </div>
                )}
                {(needCamera || options.mic) && (
                  <button
                    type="button"
                    className="capture-device-button"
                    onClick={() => void enableDevices()}
                  >
                    {working === 'devices' ? 'Finding devices…' : 'Find devices'}
                  </button>
                )}
                {options.mode !== 'camera' && options.system && (
                  <p>Enable audio in the browser’s sharing picker when available.</p>
                )}
              </fieldset>
            )}
          </div>
        )}

        {stage === 'permission' && (
          <p className="capture-message" role="status">
            Waiting for browser permission…
          </p>
        )}
        {stage === 'finishing' && (
          <p className="capture-message" role="status">
            Preparing recording…
          </p>
        )}
        {isLive && (
          <div className="capture-screen">
            <video ref={live} muted playsInline autoPlay aria-label="Live capture preview" />
            {stage === 'countdown' && (
              <output aria-live="polite" aria-atomic="true" aria-label="Recording starts in">
                {clock}
              </output>
            )}
          </div>
        )}
        {stage === 'review' && takeUrl && (
          <div className="capture-screen">
            <video
              src={takeUrl}
              controls
              playsInline
              preload="metadata"
              aria-label="Recorded take"
              onError={() => {
                setReviewError(true)
                setIssue(
                  'This browser cannot play the recording. Download it to open in a local player, or try again.',
                )
              }}
            />
          </div>
        )}
        {issue && (
          <p className="capture-message capture-error" role="alert">
            {issue}
          </p>
        )}
        {notice && (
          <p className="capture-message" role="status">
            {notice}
          </p>
        )}

        <div className="capture-actions">
          {(stage === 'setup' || stage === 'permission' || stage === 'countdown') && (
            <button ref={stage === 'setup' ? undefined : stageButton} type="button" onClick={close}>
              Cancel
            </button>
          )}
          {stage === 'setup' && (
            <button
              ref={stageButton}
              type="button"
              className="primary"
              disabled={!modeAvailable || !!working}
              onClick={() => void start()}
            >
              Start recording
            </button>
          )}
          {stage === 'recording' && (
            <button ref={stageButton} type="button" className="primary" onClick={stop}>
              <Square size={14} /> Stop recording
            </button>
          )}
          {stage === 'review' && (
            <>
              <button type="button" disabled={!!working} onClick={close}>
                Close
              </button>
              <button type="button" disabled={!!working} onClick={reset}>
                Try again
              </button>
              {typeof (window as PickerWindow).showSaveFilePicker === 'function' && (
                <button type="button" className="soft" disabled={!!working} onClick={() => void save()}>
                  {working === 'save' ? 'Saving…' : 'Save as…'}
                </button>
              )}
              <a
                className="capture-download"
                href={takeUrl || undefined}
                download={take?.name}
                aria-disabled={!!working}
                tabIndex={working ? -1 : undefined}
                onClick={download}
              >
                <Download size={14} /> Download
              </a>
              <button
                ref={stageButton}
                type="button"
                className="primary"
                disabled={!!working || reviewError}
                onClick={() => void importTake()}
              >
                {working === 'import' ? 'Importing…' : 'Add to media library'}
              </button>
            </>
          )}
        </div>
      </dialog>
    </>
  )
}
