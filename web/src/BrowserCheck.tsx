import { useEffect, useRef, useState } from 'react'
import { ArrowUpRight, CircleCheck, CircleAlert, Copy } from 'lucide-react'
import { blank, loadMedia, loadSong, uid, type Project } from './project'
import { decodeCameraAudio, mixdown } from './audio'
import { packageProject, unpackProject } from './portable'
import { splitShot } from './editing'
import { newTrack } from './tracks'
import { dismissExport, exportVideo } from './render'
import './browser-check.css'

const tasks = [
  'Open sample video and photo',
  'Cut to a beat and add a caption',
  'Save and reopen a project',
  'Mix the soundtrack',
  'Export a 720p video',
  'Play back and decode audio',
]
function read<T>(request: IDBRequest<T>) {
  return new Promise<T>((resolve, reject) => {
    request.onsuccess = () => resolve(request.result)
    request.onerror = () => reject(request.error)
  })
}
async function roundtrip(project: Project) {
  const data = await (await packageProject(project)).arrayBuffer()
  const name = 'mattcut-check-' + uid()
  const open = indexedDB.open(name, 1)
  open.onupgradeneeded = () => open.result.createObjectStore('sample')
  const db = await read(open)
  try {
    await read(db.transaction('sample', 'readwrite').objectStore('sample').put(data, 1))
    const copy = await read(db.transaction('sample').objectStore('sample').get(1))
    return await unpackProject(new Blob([copy]))
  } finally {
    db.close()
    indexedDB.deleteDatabase(name)
  }
}

async function sample(name: string, type: string) {
  const res = await fetch('/mattcut/demo/' + name)
  if (!res.ok) throw Error('Sample unavailable. Connect to the internet and retry.')
  return new File([await res.blob()], name, { type })
}
function audible(audio: AudioBuffer | null) {
  if (!audio?.getChannelData(0).some((x) => Math.abs(x) > 0.001))
    throw Error('The audio track is missing or silent.')
  return audio
}
function play(video: HTMLVideoElement) {
  return new Promise<void>((resolve, reject) => {
    const finish = (ok: boolean) => {
      window.clearTimeout(timeout)
      video.ontimeupdate = video.onerror = null
      video.pause()
      if (ok) {
        video.currentTime = 0
        resolve()
      } else reject(Error('Playback did not start. Keep this tab visible and retry.'))
    }
    const timeout = window.setTimeout(() => finish(false), 15000)
    video.ontimeupdate = () => {
      if (video.currentTime > 0.15) finish(true)
    }
    video.onerror = () => finish(false)
    video.muted = true
    video.play().catch(() => finish(false))
  })
}

export default function BrowserCheck() {
  const preview = useRef<HTMLVideoElement>(null)
  const [busy, setBusy] = useState(false)
  const [results, setResults] = useState<string[]>([])
  const [failure, setFailure] = useState('')
  const [progress, setProgress] = useState(0)
  const [copy, setCopy] = useState('')
  const [output, setOutput] = useState('')
  const exported = useRef<Blob>(undefined)
  useEffect(
    () => () => {
      if (output) URL.revokeObjectURL(output)
      if (output && exported.current) void dismissExport(exported.current)
    },
    [output],
  )
  const report = [
    'MattCut browser check',
    ...tasks.map(
      (t, i) => t + ' - ' + (results[i] ?? (i === results.length && failure ? failure : 'Not run')),
    ),
  ].join('\n')
  async function run() {
    if (busy) return
    if (preview.current && output) {
      preview.current.pause()
      preview.current.removeAttribute('src')
      preview.current.load()
    }
    setBusy(true)
    setFailure('')
    setResults([])
    setCopy('')
    setOutput('')
    setProgress(0)
    const urls: string[] = []
    let unseen: Blob | undefined
    const done = (detail: string) => setResults((old) => [...old, detail])
    try {
      const clip = await loadMedia(await sample('1.mp4', 'video/mp4'))
      urls.push(clip.url)
      const photo = await loadMedia(await sample('2.jpg', 'image/jpeg'))
      urls.push(photo.url)
      done('MP4 + JPEG')
      const song = await loadSong(await sample('beat.wav', 'audio/wav'))
      const beats = song.analysis.beats
      const beat = beats.find((b) => b.time >= 0.65 && b.time <= 1.4)
      if (!beat) throw Error('Could not find a cut point in the sample music.')
      const shot = { id: uid(), clipId: clip.id, start: 0, end: 2, offset: 0, locked: false }
      const track = newTrack('caption')
      const project: Project = {
        ...blank(),
        tracks: [...blank().tracks, track],
        duration: 2,
        fps: 24,
        clips: [clip, photo],
        song,
        beats: beats.filter((b) => b.time < 2),
        segments: [shot],
        texts: [
          {
            id: uid(),
            kind: 'caption',
            text: 'Teton Sunrise',
            position: 'top',
            track: track.id,
            start: 0,
            end: beat.time,
            backplate: true,
          },
        ],
      }
      const edit = splitShot(project, shot, beat.time)
      edit.right.clipId = photo.id
      edit.right.offset = 0
      done('Cut at ' + beat.time.toFixed(2) + 's')
      const restored = await roundtrip(edit.project)
      urls.push(...restored.clips.flatMap((c) => [c.url, c.thumb]).filter((s) => s.startsWith('blob:')))
      if (
        restored.clips.some((c) => c.offline) ||
        restored.segments.length !== 2 ||
        restored.texts?.[0].text !== 'Teton Sunrise'
      )
        throw Error('Sample project did not reopen correctly.')
      done('2 shots, 1 caption')
      const audio = audible(await mixdown(restored))
      done(audio.numberOfChannels + ' channels')
      const blob = await exportVideo(restored, audio, 720, setProgress, new AbortController().signal)
      unseen = exported.current = blob
      const format = blob.type.split(';')[0].split('/')[1]
      done(format.toUpperCase() + ' · ' + Math.round(blob.size / 1024) + ' KB')
      const file = new File([blob], 'sample.' + format, { type: blob.type })
      const decoded = await loadMedia(file)
      urls.push(decoded.url)
      if (decoded.width !== 1280 || decoded.height !== 720 || Math.abs(decoded.duration - 2) > 0.4)
        throw Error('Unexpected output size or duration.')
      const url = URL.createObjectURL(blob)
      setOutput(url)
      unseen = undefined
      const video = preview.current!
      video.src = url
      await play(video)
      audible(await decodeCameraAudio(file, decoded.duration))
      done('Video + sound')
    } catch (e) {
      if (unseen) void dismissExport(unseen)
      setFailure(e instanceof Error ? e.message : 'Could not complete this step.')
    } finally {
      urls.forEach((url) => URL.revokeObjectURL(url))
      setBusy(false)
    }
  }
  return (
    <div className="browser-check">
      <nav>
        <div className="brand">
          <img src="/mattcut/mark.svg" width="27" alt="" />
          MattCut
        </div>
        <a href="/mattcut/">
          Open editor <ArrowUpRight size={16} />
        </a>
      </nav>
      <section>
        <h1>Browser check</h1>
        <p>
          Make a two-second edit with sample footage. Your drafts stay closed. No uploads, camera or
          microphone access.
        </p>
        <div className="check-layout">
          <div>
            <video
              ref={preview}
              playsInline
              controls={!!output && !busy}
              muted
              poster="/mattcut/demo/1.jpg"
            />
            <p role="status">
              {failure
                ? 'Check stopped. Try again in a recent version of Chrome.'
                : busy
                  ? 'Keep this tab open while the check runs.'
                  : output
                    ? 'All six checks passed. Press play and unmute to listen.'
                    : 'The sample export will appear here.'}
            </p>
          </div>
          <div>
            <ol>
              {tasks.map((t, i) => {
                const active = i === results.length
                return (
                  <li
                    key={t}
                    className={
                      results[i] ? 'passed' : active && failure ? 'failed' : active && busy ? 'running' : ''
                    }
                  >
                    {results[i] ? (
                      <CircleCheck size={18} />
                    ) : active && failure ? (
                      <CircleAlert size={18} />
                    ) : (
                      <span>{i + 1}</span>
                    )}
                    <div>
                      {t}
                      <small>
                        {results[i] ??
                          (active && failure
                            ? failure
                            : active && busy
                              ? i === 4
                                ? Math.round(progress * 100) + '%'
                                : 'Running…'
                              : '')}
                      </small>
                    </div>
                  </li>
                )
              })}
            </ol>
            <div className="check-actions">
              <button className="primary" onClick={run} disabled={busy}>
                {busy ? 'Checking…' : failure || output ? 'Run again' : 'Run check'}
              </button>
              {!busy && (failure || output) && (
                <button
                  onClick={async () => {
                    try {
                      await navigator.clipboard.writeText(report)
                      setCopy('Copied')
                    } catch {
                      setCopy('Select below')
                    }
                  }}
                >
                  <Copy size={15} />
                  {copy || 'Copy results'}
                </button>
              )}
            </div>
            {copy === 'Select below' && (
              <textarea
                aria-label="Check results"
                readOnly
                onFocus={(e) => e.target.select()}
                value={report}
              />
            )}
          </div>
        </div>
      </section>
    </div>
  )
}
