import { AudioLines, Mic, Plus, Scissors, Square, Trash2, Volume2, VolumeX } from 'lucide-react'
import { useEffect, useRef, useState } from 'react'
import { decodeAudioFile, decodeCameraAudio, type AudioItem, type Mix } from './audio'
import { whyNot } from './import-problems'
import type { Segment } from './model'
import { seconds, uid, type Project } from './project'
import { canSplit, splitItem } from './items'
import { TrimButtons, type Trim } from './TrimButtons'
import { openToDo } from './compounds'
import { isLocked } from './tracks'
import './audio.css'

type Props = {
  p: Project
  time: number
  selected?: Segment
  edit: (p: Project) => boolean
  activeId: string
  select: (id: string) => void
  report: (message: string) => void
  fail: (problems: string[]) => void
  trim: Trim
}

function TimeField({
  label,
  value,
  min = 0,
  max,
  change,
}: {
  label: string
  value: number
  min?: number
  max?: number
  change: (value: number) => void
}) {
  return (
    <label className="audio-value">
      {label}
      <input
        key={value}
        type="number"
        step="any"
        min={min}
        max={max}
        defaultValue={Number(value.toFixed(3))}
        onKeyDown={(e) => {
          if (e.key === 'Escape') e.currentTarget.value = String(Number(value.toFixed(3)))
          if (e.key === 'Enter' || e.key === 'Escape') e.currentTarget.blur()
        }}
        onBlur={(e) => {
          const field = e.currentTarget
          const input = field.valueAsNumber
          const original = Number(value.toFixed(3))
          if (!Number.isFinite(input) || input === original) {
            field.value = String(original)
            return
          }
          const next = Math.min(max ?? Infinity, Math.max(min, input))
          field.value = String(Number(next.toFixed(3)))
          if (next !== value) change(next)
        }}
      />
    </label>
  )
}

function MixControls({ mix, duration, change }: { mix?: Mix; duration: number; change: (mix: Mix) => void }) {
  const volume = Math.round((mix?.volume ?? 1) * 100)
  return (
    <>
      <div className="audio-level">
        <label className="audio-value">
          Volume <span className="mono">{volume}%</span>
          <input
            type="range"
            min={0}
            max={200}
            value={volume}
            onChange={(e) => change({ ...mix, volume: e.target.valueAsNumber / 100 })}
          />
        </label>
        <button
          type="button"
          className="soft audio-mute"
          aria-label="Mute audio"
          aria-pressed={Boolean(mix?.mute)}
          title={mix?.mute ? 'Unmute' : 'Mute'}
          onClick={() => change({ ...mix, mute: !mix?.mute })}
        >
          {mix?.mute ? <VolumeX size={16} /> : <Volume2 size={16} />}
        </button>
      </div>
      <div className="audio-grid">
        <TimeField
          label="Fade in (s)"
          min={0}
          max={duration}
          value={mix?.fadeIn ?? 0}
          change={(fadeIn) => change({ ...mix, fadeIn })}
        />
        <TimeField
          label="Fade out (s)"
          min={0}
          max={duration}
          value={mix?.fadeOut ?? 0}
          change={(fadeOut) => change({ ...mix, fadeOut })}
        />
      </div>
    </>
  )
}

function setCameraMix(p: Project, id: string, mix: Mix) {
  const update = (s: Segment) => (s.id === id ? { ...s, mix } : s)
  return { ...p, segments: p.segments.map(update), overlays: p.overlays?.map(update) }
}

export function AudioPanel({ p, time, selected, edit, activeId, select, report, fail, trim }: Props) {
  const input = useRef<HTMLInputElement>(null)
  const recorder = useRef<MediaRecorder | null>(null)
  const stream = useRef<MediaStream | null>(null)
  const active = useRef(false)
  const latest = useRef({ p, edit, select, report, fail })
  latest.current = { p, edit, select, report, fail }
  const [busy, work] = useState('')
  const audio = p.audio ?? []
  const current = audio.find((track) => track.id === activeId)
  const camera = p.clips.find((clip) => clip.id === selected?.clipId && clip.kind !== 'image')
  const compound = camera?.kind === 'compound'

  useEffect(() => {
    active.current = true
    work('')
    return () => {
      active.current = false
      if (recorder.current?.state === 'recording') recorder.current.stop()
      recorder.current = null
      stream.current?.getTracks().forEach((track) => track.stop())
      stream.current = null
    }
  }, [p.id])

  const sameProject = (id: string) => active.current && latest.current.p.id === id

  function append(items: AudioItem[], projectId: string, detach?: { id: string; mix: Mix }) {
    if (!items.length || !sameProject(projectId)) return
    const now = latest.current
    let next = { ...now.p, audio: [...(now.p.audio ?? []), ...items] }
    if (detach && [...next.segments, ...(next.overlays ?? [])].some((s) => s.id === detach.id)) {
      next = { ...setCameraMix(next, detach.id, detach.mix), audio: next.audio }
    }
    if (now.edit(next)) now.select(items.at(-1)!.id)
  }

  async function addFiles(files: File[], start: number, projectId: string) {
    if (!files.length) return
    work('Reading audio…')
    try {
      const items = await Promise.all(
        files.map(async (file): Promise<AudioItem | string> => {
          try {
            const buffer = await decodeAudioFile(file)
            return {
              id: uid(),
              name: file.name,
              file,
              start,
              end: start + buffer.duration,
              offset: 0,
              sourceDuration: buffer.duration,
            }
          } catch {
            return whyNot(file, 'sound')
          }
        }),
      )
      append(
        items.filter((item) => typeof item !== 'string'),
        projectId,
      )
      const problems = items.filter((item) => typeof item === 'string')
      if (problems.length && sameProject(projectId)) latest.current.fail(problems)
    } finally {
      if (sameProject(projectId)) work('')
    }
  }

  async function extract() {
    if (!selected || !camera?.file) return
    const file = camera.file
    const projectId = p.id
    work('Extracting…')
    try {
      const buffer = await decodeCameraAudio(file, camera.duration)
      if (!buffer) throw Error('This clip has no audio track.')
      if (!sameProject(projectId)) return
      const now = latest.current.p
      const video = [...now.segments, ...(now.overlays ?? [])].find((s) => s.id === selected.id)
      if (!video || video.clipId !== camera.id) return
      const { start, end, offset, mix, speed } = video
      append(
        [
          {
            id: uid(),
            name: `${camera.name} audio`,
            file,
            start,
            end,
            offset,
            speed,
            loopDuration: camera.duration,
            sourceDuration: camera.duration,
            mix: { ...mix, mute: false },
          },
        ],
        projectId,
        { id: video.id, mix: { ...mix, mute: true } },
      )
    } catch (error) {
      if (sameProject(projectId))
        latest.current.report(error instanceof Error ? error.message : 'Could not extract camera audio.')
    } finally {
      if (sameProject(projectId)) work('')
    }
  }

  async function record() {
    const projectId = p.id
    const start = time
    if (!navigator.mediaDevices?.getUserMedia || typeof MediaRecorder === 'undefined') {
      report('Microphone recording is unavailable in this browser.')
      return
    }
    work('Waiting for microphone…')
    let microphone: MediaStream | undefined
    try {
      microphone = await navigator.mediaDevices.getUserMedia({ audio: true })
      if (!sameProject(projectId)) {
        microphone.getTracks().forEach((track) => track.stop())
        return
      }
      const preferred = ['audio/webm;codecs=opus', 'audio/mp4'].find((format) =>
        MediaRecorder.isTypeSupported(format),
      )
      const capture = new MediaRecorder(microphone, preferred ? { mimeType: preferred } : undefined)
      const chunks: Blob[] = []
      let failed = false
      capture.ondataavailable = (event) => {
        if (event.data.size) chunks.push(event.data)
      }
      capture.onerror = () => {
        failed = true
        microphone?.getTracks().forEach((track) => track.stop())
        if (sameProject(projectId)) {
          work('')
          latest.current.report('Microphone recording stopped because of an error.')
        }
      }
      capture.onstop = () => {
        microphone?.getTracks().forEach((track) => track.stop())
        if (recorder.current === capture) {
          recorder.current = null
          stream.current = null
        }
        if (failed || !sameProject(projectId)) return
        if (!chunks.length) {
          work('')
          latest.current.report('The microphone captured no audio.')
          return
        }
        const type = capture.mimeType || chunks[0].type || 'audio/webm'
        const extension = type.includes('mp4') ? 'm4a' : type.includes('ogg') ? 'ogg' : 'webm'
        void addFiles([new File(chunks, `Voiceover.${extension}`, { type })], start, projectId)
      }
      capture.start()
      recorder.current = capture
      stream.current = microphone
      work('recording')
    } catch {
      microphone?.getTracks().forEach((track) => track.stop())
      if (sameProject(projectId)) {
        work('')
        latest.current.report(
          'Could not start the microphone. Check browser permissions and the input device.',
        )
      }
    }
  }

  function updateTrack(item: AudioItem) {
    edit({ ...p, audio: audio.map((track) => (track.id === item.id ? item : track)) })
  }

  function split(item: AudioItem) {
    const { project, right } = splitItem(p, item, time)
    if (edit(project)) select(right.id)
  }

  const duration = current ? current.end - current.start : 0
  const speed = current?.speed ?? 1
  const minLength = Math.min(0.02, duration)
  const latestOffset =
    current?.loopDuration ??
    (current?.sourceDuration == null ? undefined : Math.max(0, current.sourceDuration - minLength * speed))
  const maxLength =
    current?.loopDuration || current?.sourceDuration == null
      ? undefined
      : Math.max(minLength, (current.sourceDuration - current.offset) / speed)
  const recording = busy === 'recording'

  return (
    <div className="audio-panel">
      <div className="audio-actions">
        <button
          className="soft"
          type="button"
          disabled={Boolean(busy)}
          onClick={() => input.current?.click()}
        >
          <Plus size={15} /> Add audio
        </button>
        <button
          className={`soft ${recording ? 'audio-recording' : ''}`}
          type="button"
          disabled={Boolean(busy) && !recording}
          onClick={() => {
            if (recording) {
              if (recorder.current?.state === 'recording') recorder.current.stop()
              work('Finishing recording…')
            } else {
              void record()
            }
          }}
        >
          {recording ? (
            <>
              <Square size={14} /> Stop recording
            </>
          ) : (
            <>
              <Mic size={15} /> Record
            </>
          )}
        </button>
      </div>
      <input
        ref={input}
        type="file"
        hidden
        aria-label="Add audio tracks"
        accept="audio/*,.wav,.mp3,.m4a,.aac,.flac,.ogg,.opus,.aiff,.webm"
        multiple
        onChange={(e) => {
          const files = Array.from(e.currentTarget.files ?? [])
          e.currentTarget.value = ''
          void addFiles(files, time, p.id)
        }}
      />
      {busy && (
        <p className="audio-status" role="status">
          {recording ? 'Recording microphone…' : busy}
        </p>
      )}

      {audio.length > 0 && (
        <section className="audio-section" aria-label="Audio clips">
          <h3>Audio clips</h3>
          <div className="audio-clips">
            {audio.map((item) => (
              <button
                className="audio-clip"
                type="button"
                key={item.id}
                aria-pressed={activeId === item.id}
                title={item.name}
                onClick={() => select(item.id)}
              >
                <AudioLines size={15} /> <span>{item.name}</span>{' '}
                <small className="mono">{seconds(item.start)}</small>
              </button>
            ))}
          </div>
          {current && isLocked(p, current) && <p className="tip">Unlock the item or track to edit it.</p>}
          {current && (
            <fieldset className="itemSettings" disabled={isLocked(p, current)}>
              <div className="audio-grid">
                <TimeField
                  label="Start (s)"
                  value={current.start}
                  change={(start) => updateTrack({ ...current, start, end: start + duration })}
                />
                <TimeField
                  label="Duration (s)"
                  value={duration}
                  min={minLength}
                  max={maxLength}
                  change={(length) => updateTrack({ ...current, end: current.start + length })}
                />
              </div>
              <TimeField
                label="Source in (s)"
                value={current.offset}
                max={latestOffset}
                change={(offset) => {
                  const length =
                    current.loopDuration || current.sourceDuration == null
                      ? duration
                      : Math.min(duration, (current.sourceDuration - offset) / speed)
                  updateTrack({ ...current, offset, end: current.start + length })
                }}
              />
              <MixControls
                mix={current.mix}
                duration={duration}
                change={(mix) => updateTrack({ ...current, mix })}
              />
              <TrimButtons trim={trim} />
              <div className="audio-actions">
                <button
                  type="button"
                  className="soft"
                  disabled={!canSplit(current, time)}
                  onClick={() => split(current)}
                >
                  <Scissors size={14} /> Split at playhead
                </button>
                <button
                  type="button"
                  className="soft"
                  onClick={() => {
                    if (edit({ ...p, audio: audio.filter((track) => track.id !== current.id) })) select('')
                  }}
                >
                  <Trash2 size={14} /> Remove
                </button>
              </div>
            </fieldset>
          )}
        </section>
      )}

      {p.song && (
        <section className="audio-section" aria-label="Soundtrack">
          <h3>Soundtrack</h3>
          <p className="audio-source" title={p.song.name}>
            {p.song.name}
          </p>
          <MixControls
            mix={p.musicMix}
            duration={Math.min(p.duration, p.song.buffer.duration)}
            change={(musicMix) => edit({ ...p, musicMix })}
          />
        </section>
      )}

      <section className="audio-section" aria-label="Camera audio">
        <h3>Camera audio</h3>
        {selected && camera && (camera.file || compound) ? (
          <fieldset className="itemSettings" disabled={isLocked(p, selected)}>
            <p className="audio-source" title={camera.name}>
              {camera.name}
            </p>
            {isLocked(p, selected) && <p className="tip">Unlock the item or track to edit it.</p>}
            <MixControls
              mix={selected.mix}
              duration={selected.end - selected.start}
              change={(mix) => edit(setCameraMix(p, selected.id, mix))}
            />
            <button
              className="soft audio-extract"
              type="button"
              disabled={compound || Boolean(busy)}
              title={compound ? openToDo : undefined}
              onClick={() => void extract()}
            >
              <AudioLines size={15} /> Extract to audio clip
            </button>
          </fieldset>
        ) : (
          <p className="audio-source">Select an imported video clip to adjust its audio.</p>
        )}
      </section>
    </div>
  )
}
