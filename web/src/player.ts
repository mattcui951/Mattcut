import { useEffect, useRef, useState } from 'react'
import { prepareAudio, scheduleAudio } from './audio'
import { isHeld, pauseJobs, removeBroken, takeFile, watchFiles } from './cache'
import { copyName } from './copies'
import type { Clip } from './model'
import { partAt } from './parts'
import { Preview, type AngleGrid, type PreviewQuality } from './render'
import { clamp, type Project } from './project'
import { restAt } from './sequences'

const scrubLength = 0.08
const scrubFade = 0.005
const scrubPause = 0.06
type Output = { sink: string; fail: (device: string) => void }

/** Where the playhead stays after playback, so that the picture stays: not before a shown start or end that it has passed. */
function stoppedAt(p: Project, time: number) {
  const hidden = new Set(p.tracks.filter((track) => track.hidden).map(({ id }) => id))
  const rested = restAt(p, time)
  const passed = [...p.segments, ...(p.overlays ?? []), ...(p.texts ?? [])]
    .filter((item) => !hidden.has(item.track ?? 'main'))
    .flatMap(({ start, end }) => [start, end])
    .filter((point) => point > rested && point <= time)
  return Math.max(rested, ...passed)
}

export function usePlayer(p: Project, quality: PreviewQuality, output: Output, onError?: (error: unknown) => void, unreadable?: () => void) {
  const canvas = useRef<HTMLCanvasElement>(null),
    preview = useRef<Preview | null>(null)
  const ctx = useRef<AudioContext | null>(null),
    gain = useRef<GainNode | null>(null),
    stopAudio = useRef<(() => void) | undefined>(undefined)
  const [time, show] = useState(0),
    [playing, setPlaying] = useState(false),
    [mute, setMute] = useState(false),
    [problem, setProblem] = useState('')
  const pos = useRef(0),
    running = useRef(false),
    pending = useRef(false),
    muted = useRef(false),
    raf = useRef(0),
    version = useRef(0)
  const scene = useRef(p)
  const piece = useRef<GainNode>(null)
  const lastPiece = useRef(0)
  const reversing = useRef(false)
  const shownQuality = useRef(quality)
  /** The ready copy of a video. Full quality shows the originals. */
  function copyOf(clip: Clip) {
    const name = shownQuality.current === 'full' ? undefined : copyName(clip)
    return name && isHeld(name) ? name : undefined
  }
  useEffect(() => {
    try {
      if (canvas.current) preview.current = new Preview(canvas.current, setProblem, { copyOf, partAt, take: takeFile, failed: removeBroken, unreadable })
    } catch (error) {
      setProblem(error instanceof Error ? error.message : String(error))
    }
    const unwatch = watchFiles(() => preview.current?.scheduleRedraw())
    return () => {
      unwatch()
      preview.current?.dispose()
      preview.current = null
      cancelPlayback()
      void ctx.current?.close()
      ctx.current = null
      gain.current = null
    }
  }, [])
  useEffect(() => {
    scene.current = p
    shownQuality.current = quality
    // A new frame rate or a removed point. Playback keeps its running time.
    if (!running.current) {
      pos.current = restAt(p, pos.current)
      show(pos.current)
    }
    preview.current?.draw(p, pos.current, running.current && !reversing.current)
  }, [p, quality])
  useEffect(() => {
    pauseJobs('playback', playing)
  }, [playing])
  function applySink(audio: AudioContext & { sinkId?: string; setSinkId?: (id: string) => Promise<void> }) {
    if ((audio.sinkId ?? '') !== output.sink) void audio.setSinkId?.(output.sink).catch(() => output.fail(output.sink))
  }
  useEffect(() => {
    if (ctx.current) applySink(ctx.current)
  }, [output.sink])
  /** Sound starts with the first use, because browsers want a click before. */
  function openAudio() {
    if (!ctx.current || !gain.current) {
      ctx.current = new AudioContext()
      gain.current = ctx.current.createGain()
      gain.current.connect(ctx.current.destination)
      applySink(ctx.current)
    }
    return { audio: ctx.current, master: gain.current }
  }
  /** Fades the piece that is heard while scrubbing. */
  function endPiece() {
    if (!piece.current || !ctx.current) return
    const { gain: level } = piece.current, now = ctx.current.currentTime
    level.cancelScheduledValues(now)
    level.setValueAtTime(level.value, now)
    level.linearRampToValueAtTime(0, now + scrubFade)
    piece.current = null
  }
  /** Moves the playhead and plays a short piece of the sound from there. False when the last piece is too recent for one. */
  function scrub(t: number) {
    const now = performance.now() / 1000
    seek(t)
    if (muted.current || typeof AudioContext === 'undefined') return true
    if (now - lastPiece.current < scrubPause) return false
    lastPiece.current = now
    void sound(pos.current, version.current).catch(() => {})
    return true
  }
  async function sound(at: number, session: number) {
    // Sound that is decoded is there at once. Otherwise this move stays silent and the decoding goes on.
    const sources = await Promise.race([prepareAudio(scene.current), new Promise<undefined>((done) => setTimeout(done))])
    if (!sources || session !== version.current || pending.current || running.current) return
    const { audio, master } = openAudio()
    await audio.resume()
    if (session !== version.current || pending.current || running.current) return
    endPiece()
    const when = audio.currentTime + scrubFade, level = audio.createGain()
    level.connect(master)
    level.gain.setValueAtTime(0, when)
    level.gain.linearRampToValueAtTime(1, when + scrubFade)
    level.gain.setValueAtTime(1, when + scrubLength - scrubFade)
    level.gain.linearRampToValueAtTime(0, when + scrubLength)
    piece.current = level
    scheduleAudio(audio, level, sources, when, at, Math.min(at + scrubLength, scene.current.duration))
  }
  function cancelPlayback() {
    ++version.current
    running.current = false
    reversing.current = false
    pending.current = false
    cancelAnimationFrame(raf.current)
    stopAudio.current?.()
    stopAudio.current = undefined
  }
  /** Ends playback and reverse and draws the playhead. */
  function halt() {
    cancelPlayback()
    setPlaying(false)
    preview.current?.draw(scene.current, pos.current, false)
  }
  function stop() {
    if (running.current) {
      pos.current = stoppedAt(scene.current, pos.current)
      show(pos.current)
    }
    halt()
  }
  /** `project` is the one the time is meant for, when the player does not have it yet. Returns where the playhead rests. */
  function seek(t: number, project = scene.current) {
    pos.current = restAt(project, t)
    show(pos.current)
    halt()
    return pos.current
  }
  /** Shows another time without moving the playhead. Without a time the preview returns to the playhead. */
  function peek(t?: number) {
    if (running.current || pending.current) return
    if (t === undefined) preview.current?.draw(scene.current, pos.current, false)
    else preview.current?.peek(scene.current, t)
  }
  // Decode reverse shuttle frames at their source timestamps. Native media
  // playback rates cannot reliably run backwards across browser engines.
  function reverse() {
    if (!p.duration) return
    cancelPlayback()
    const session = version.current
    const offset = pos.current > 0 ? pos.current : p.duration
    const start = performance.now()
    running.current = true
    reversing.current = true
    setPlaying(true)
    const frame = () => {
      if (!running.current || version.current !== session) return
      pos.current = Math.max(0, offset - (performance.now() - start) / 1000)
      show(pos.current)
      if (pos.current <= 0) {
        stop()
        return
      }
      preview.current?.draw(scene.current, pos.current, false)
      raf.current = requestAnimationFrame(frame)
    }
    frame()
  }
  async function play(until = p.duration) {
    if (!p.duration) return
    if (running.current || pending.current) {
      stop()
      return
    }
    if (pos.current >= p.duration - 0.002) pos.current = 0
    const session = ++version.current
    endPiece()
    pending.current = true
    setPlaying(true)
    const animate = (clock: () => number, start: number) => {
      const offset = pos.current
      pending.current = false
      running.current = true
      const frame = () => {
        if (!running.current || session !== version.current) return
        const project = scene.current
        const end = Math.min(project.duration, until)
        pos.current = clamp(offset + Math.max(0, clock() - start), 0, end)
        show(pos.current)
        if (pos.current >= end) {
          stop()
          return
        }
        preview.current?.draw(project, pos.current, true)
        raf.current = requestAnimationFrame(frame)
      }
      frame()
    }
    try {
      if (typeof AudioContext === 'undefined') {
        muted.current = true
        setMute(true)
        const clock = () => performance.now() / 1000
        animate(clock, clock())
        return
      }
      const { audio, master } = openAudio()
      const [sources] = await Promise.all([
        prepareAudio(p, (message) => {
          if (session === version.current) onError?.(new Error(message))
        }),
        audio.resume(),
      ])
      if (session !== version.current) return
      const start = audio.currentTime + 0.02
      master.gain.value = muted.current ? 0 : 1
      stopAudio.current = scheduleAudio(
        audio,
        master,
        sources,
        start,
        pos.current,
        Math.min(until, p.duration),
      )
      animate(() => audio.currentTime, start)
    } catch (error) {
      if (session !== version.current) return
      stop()
      onError?.(error)
    }
  }
  function toggleMute() {
    if (typeof AudioContext === 'undefined') return
    muted.current = !muted.current
    if (gain.current && ctx.current)
      gain.current.gain.setTargetAtTime(muted.current ? 0 : 1, ctx.current.currentTime, 0.008)
    setMute(muted.current)
  }
  /** Draws all angles of a multicamera shot on a canvas of their own. */
  const showAngles = (grid: AngleGrid | undefined) => preview.current?.showAngles(grid)
  return { canvas, showAngles, backward: reversing.current, play, reverse, stop, seek, scrub, peek, time, playing, mute, toggleMute, problem }
}
