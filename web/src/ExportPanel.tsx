import { Download, FileMusic, FileVideo, FolderOpen } from 'lucide-react'
import { useEffect, useRef, useState, type RefObject } from 'react'
import { downloadWav, mixdown } from './audio'
import { shownClips } from './compounds'
import { clock, type Project } from './project'
import { useStoredChoice } from './choice'
import { encoderKey } from './stored-choice'
import {
  defaultVideoBitrate,
  encoders,
  exportDimensions,
  resolutions,
  videoBitrate,
  type EncoderChoice,
  type Resolution,
} from './model'
import { findUnsupportedSizes } from './export-client'
import { pauseJobs } from './cache'
import { dismissExport, exportVideo, type VideoFormat } from './render'
import './ExportPanel.css'

const formats = {
  mp4: { label: 'MP4', mime: 'video/mp4' },
  mov: { label: 'MOV', mime: 'video/quicktime' },
  webm: { label: 'WebM', mime: 'video/webm' },
} as const
type Format = VideoFormat | 'auto'
type Quality = 'auto' | 'small' | 'high' | 'custom'
type PickerWindow = Window & {
  showSaveFilePicker?: (options: {
    suggestedName: string
    types: { description: string; accept: Record<string, string[]> }[]
    excludeAcceptAllOption: boolean
  }) => Promise<FileSystemFileHandle>
}
type Result = { url: string; name: string; blob: Blob; format: VideoFormat; videoBitrate: number }

export function ExportPanel({
  p,
  setFps,
  report,
  abort,
  readable,
}: {
  p: Project
  setFps: (fps: number) => void
  report: (message: string) => void
  abort: RefObject<AbortController | null>
  close: () => void
  /** The project with stored copies in place of files that cannot be read any more. */
  readable: () => Promise<Project>
}) {
  const [filename, setFilename] = useState(p.name)
  const [resolution, setResolution] = useState<Resolution>(p.resolution ?? 720)
  const [format, setFormat] = useState<Format>('auto')
  const [quality, setQuality] = useState<Quality>('auto')
  const [encoder, setEncoder] = useStoredChoice<EncoderChoice>(encoderKey, encoders, 'no-preference')
  const [unsupported, setUnsupported] = useState<Resolution[]>([])
  const [customBitrate, setCustomBitrate] = useState('')
  const [progress, setProgress] = useState<number | null>(null)
  const [result, setResult] = useState<Result | null>(null)
  const [mixing, setMixing] = useState(false)
  const [saving, setSaving] = useState(false)
  const copying = useRef<Promise<unknown>>(undefined)
  const keepFor = (copy: Promise<unknown>) => {
    copying.current = Promise.all([copying.current, copy])
  }
  const [message, setMessage] = useState<{ text: string; error?: boolean; cause?: string } | null>(null)
  const fps = p.fps ?? 30
  const visible = !!(p.segments.length || p.overlays?.length || p.texts?.length)
  const disabled = progress !== null || !!result || mixing
  const exporting = progress !== null || mixing
  useEffect(() => {
    pauseJobs('export', exporting)
    return () => pauseJobs('export', false)
  }, [exporting])
  const canPick = window.isSecureContext && typeof (window as PickerWindow).showSaveFilePicker === 'function'
  const standard = defaultVideoBitrate(resolution)
  const target = quality === 'custom' ? Number(customBitrate) * 1000 : videoBitrate(quality, resolution)
  const validBitrate = Number.isInteger(target / 1000) && target >= 100_000 && target <= 100_000_000
  const baseName =
    (filename.trim() || p.name.trim() || 'MattCut')
      .replace(/[<>:"/\\|?*\x00-\x1f]/g, '_')
      .replace(/\.(mp4|mov|webm|wav)$/i, '')
      .replace(/[. ]+$/g, '') || 'MattCut'

  useEffect(() => {
    const controller = new AbortController()
    findUnsupportedSizes(p.ratio, fps, format, controller.signal)
      .then((sizes) => !controller.signal.aborted && setUnsupported(sizes))
      // The export itself explains a size that does not work.
      .catch(() => undefined)
    return () => controller.abort()
  }, [p.ratio, fps, format])

  useEffect(() => {
    if (!result) return
    return () => {
      URL.revokeObjectURL(result.url)
      // A copy that is still being made keeps the file until it is done.
      void Promise.resolve(copying.current).then(() => dismissExport(result.blob))
    }
  }, [result])

  async function render() {
    if (abort.current || !validBitrate) return
    if (
      p.clips.some((clip) => clip.offline && shownClips(p).has(clip.id))
    ) {
      setMessage({ text: 'Relink unavailable videos in Media before exporting.', error: true })
      return
    }
    const controller = new AbortController()
    abort.current = controller
    setMessage(null)
    setProgress(0)
    let blob: Blob | undefined
    try {
      const p = await readable()
      const audio = await mixdown(p, report)
      controller.signal.throwIfAborted()
      let videoBitrate = 0
      blob = await exportVideo(p, audio, resolution, setProgress, controller.signal, {
        format,
        bitrate: target,
        encoder,
        onVideoBitrate: (value) => {
          videoBitrate = value
        },
      })
      controller.signal.throwIfAborted()
      const container = (Object.keys(formats) as VideoFormat[]).find((key) => blob!.type === formats[key].mime)
      if (!container) throw new Error('The encoder returned an unknown video format.')
      setResult({
        blob,
        format: container,
        url: URL.createObjectURL(blob),
        name: baseName + '.' + container,
        videoBitrate,
      })
    } catch (error) {
      if (blob) void dismissExport(blob)
      if (abort.current !== controller) return
      setMessage(
        controller.signal.aborted
          ? { text: 'Export canceled.' }
          : {
              text: error instanceof Error ? error.message : String(error),
              error: true,
              cause: error instanceof Error && typeof error.cause === 'string' ? error.cause : undefined,
            },
      )
    } finally {
      if (abort.current === controller) {
        abort.current = null
        setProgress(null)
      }
    }
  }

  async function saveWav() {
    setMixing(true)
    setMessage(null)
    try {
      const audio = await mixdown(await readable(), report)
      if (!audio) throw new Error('No audible tracks to export.')
      downloadWav(audio, baseName)
    } catch (error) {
      setMessage({ text: error instanceof Error ? error.message : String(error), error: true })
    } finally {
      setMixing(false)
    }
  }

  async function saveAs() {
    if (!result || saving) return
    const picker = (window as PickerWindow).showSaveFilePicker
    if (!picker) return
    setMessage(null)
    setSaving(true)
    let file: FileSystemFileHandle | undefined
    let writer: FileSystemWritableFileStream | undefined
    try {
      const { label, mime } = formats[result.format]
      file = await picker.call(window, {
        suggestedName: result.name,
        types: [{ description: label + ' video', accept: { [mime]: ['.' + result.format] } }],
        excludeAcceptAllOption: true,
      })
      writer = await file.createWritable()
      await writer.write(result.blob)
      await writer.close()
      setMessage({ text: 'Saved ' + file.name })
    } catch (error) {
      await writer?.abort().catch(() => undefined)
      if (!file && error instanceof DOMException && error.name === 'AbortError') return
      setMessage({
        text: 'MattCut could not write to that destination. Choose another folder or use Download.',
        error: true,
      })
    } finally {
      setSaving(false)
    }
  }

  return (
    <div className="export-panel">
      <div className="exporttitle">
        <FileVideo />
        <span>{p.name || 'Untitled edit'}</span>
        <small>
          {clock(p.duration)} · {fps} fps
        </small>
      </div>
      <label>
        File name
        <input
          value={filename}
          maxLength={100}
          disabled={disabled}
          onChange={(e) => setFilename(e.target.value)}
        />
      </label>
      <div className="exportOptions">
        <label className={unsupported.includes(resolution) ? 'wholeRow' : ''}>
          Resolution
          <select
            disabled={disabled}
            value={resolution}
            onChange={(e) => setResolution(+e.target.value as Resolution)}
          >
            {resolutions.map((value) => {
              const { width, height } = exportDimensions(p.ratio, value)
              return (
                <option value={value} key={value} disabled={unsupported.includes(value)}>
                  {width} × {height}
                  {unsupported.includes(value) && ' (not supported here)'}
                </option>
              )
            })}
          </select>
        </label>
        <label>
          Frame rate
          <select value={fps} disabled={disabled} onChange={(e) => setFps(+e.target.value)}>
            {[24, 25, 30, 60].map((n) => (
              <option key={n} value={n}>
                {n} fps
              </option>
            ))}
          </select>
        </label>
        <label>
          Format
          <select value={format} disabled={disabled} onChange={(e) => setFormat(e.target.value as Format)}>
            <option value="auto">Automatic</option>
            {Object.entries(formats).map(([key, { label }]) => (
              <option key={key} value={key}>
                {label}
              </option>
            ))}
          </select>
        </label>
        <label>
          Quality
          <select
            value={quality}
            disabled={disabled}
            onChange={(e) => {
              if (e.target.value === 'custom' && !customBitrate) setCustomBitrate(String(standard / 1000))
              setQuality(e.target.value as Quality)
            }}
          >
            <option value="auto">Automatic</option>
            <option value="small">Smaller file</option>
            <option value="high">Higher quality</option>
            <option value="custom">Custom bitrate</option>
          </select>
        </label>
        <label>
          Encoder
          <select
            value={encoder}
            disabled={disabled}
            onChange={(e) => setEncoder(e.target.value as EncoderChoice)}
          >
            {Object.entries(encoders).map(([key, label]) => (
              <option key={key} value={key}>
                {label}
              </option>
            ))}
          </select>
        </label>
      </div>
      {quality === 'custom' && (
        <label>
          Video bitrate (kbps)
          <input
            type="number"
            min={100}
            max={100_000}
            step={1}
            value={customBitrate}
            disabled={disabled}
            aria-invalid={!validBitrate}
            onChange={(e) => setCustomBitrate(e.target.value)}
          />
        </label>
      )}
      {result ? (
        <p className="tip">
          Variable bitrate video averaged {Math.round(result.videoBitrate / 1000)} kbps with a target of{' '}
          {target / 1000} kbps.
        </p>
      ) : validBitrate ? (
        <p className="tip">
          {format === 'auto' ? 'MP4 with WebM fallback. ' : ''}
          Video target {target / 1000} kbps · about{' '}
          {Math.max(1, Math.round((target * p.duration) / 8_000_000))} MB plus audio.
        </p>
      ) : (
        <p className="tip" role="status">
          Enter a whole number from 100 to 100,000 kbps.
        </p>
      )}
      {message && (
        <p className="export-message" role={message.error ? 'alert' : 'status'}>
          {message.text}
        </p>
      )}
      {message?.cause && <p className="export-message">{message.cause}</p>}
      {progress !== null ? (
        <>
          <progress max={1} value={progress} aria-label="Video export progress" />
          <div className="filetools">
            <span>Rendering {Math.round(100 * progress)}%</span>
            <button className="soft" onClick={() => abort.current?.abort()}>
              Cancel
            </button>
          </div>
        </>
      ) : result ? (
        <div className="export-actions">
          <a
            className="primary wide"
            href={result.url}
            download={result.name}
            // A download fails if its file is deleted before the browser has opened it, and nothing reports when it has.
            onClick={() => keepFor(new Promise((later) => setTimeout(later, 10_000)))}
          >
            <Download />
            Download {result.format.toUpperCase()}
          </a>
          {canPick && (
            <button className="soft wide" onClick={() => keepFor(saveAs())} disabled={saving}>
              <FolderOpen />
              {saving ? 'Saving…' : 'Save as…'}
            </button>
          )}
        </div>
      ) : (
        <div className="export-actions">
          <button className="soft wide" onClick={() => void saveWav()} disabled={mixing}>
            <FileMusic />
            {mixing ? 'Mixing audio…' : 'Save audio as WAV'}
          </button>
          <button
            disabled={!visible || mixing || !validBitrate}
            className="primary wide"
            onClick={() => void render()}
          >
            <Download />
            Export video
          </button>
        </div>
      )}
    </div>
  )
}
