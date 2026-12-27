import { prepareAudio, renderNatural, voices } from './audio'
import { cuesOnTimeline, stretches, toNatural } from './natural'
import { uid, type Project } from './project'
import { heard } from './tracks'
import type { TextCue } from './titles'
const rate = 16000
type Interval = { from: number; to: number; start: number; end: number }
type Result = { window: Interval; chunks: Array<{ text: string; timestamp: [number, number | null] }> }
export type Progress = { label: string; fraction: number }
export type SpeechModel = 'tiny' | 'base'
export class NoSpeechError extends Error {
  override name = 'NoSpeechError'
}
export function speechSources(p: Project) {
  const sources = []
  const { segments, overlays, audio } = heard({ ...p, tracks: [] })
  const used = new Set([...segments, ...overlays].map((s) => s.clipId))
  const videos = p.clips.filter((c) => used.has(c.id) && (c.kind === 'compound' || (c.file && !c.offline && c.kind === 'video')))
  if (videos.length) sources.push({ id: 'camera', label: 'Original video audio' })
  for (const a of audio)
    sources.push({ id: 'audio:' + a.id, label: a.name + ' · ' + Number(a.start.toFixed(2)) + 's' })
  if (p.song) sources.push({ id: 'song', label: 'Soundtrack · ' + p.song.name })
  if (videos.length > 1)
    for (const c of videos) sources.push({ id: 'clip:' + c.id, label: 'Video · ' + c.name })
  if (sources.length) sources.push({ id: 'mix', label: 'Full timeline mix' })
  return sources
}
// Soloing a source deliberately ignores its mute and gain settings, also those of its track. Keep every
// timeline position, playback rate, cut and source offset intact.
export function solo(p: Project, source: string): Project {
  if (source === 'mix') return p
  const keep = (clipId: string) => source === 'camera' || source === 'clip:' + clipId
  return {
    ...p,
    // One camera of an open multicamera clip is wanted, whichever is heard.
    activeSequence: source.startsWith('clip:') ? undefined : p.activeSequence,
    tracks: p.tracks.map((track) => ({ ...track, muted: false })),
    song: source === 'song' ? p.song : null,
    musicMix: undefined,
    audio: p.audio?.filter((a) => 'audio:' + a.id === source).map((a) => ({ ...a, mix: undefined })),
    segments: p.segments.filter((s) => keep(s.clipId)).map((s) => ({ ...s, mix: undefined })),
    overlays: p.overlays?.filter((s) => keep(s.clipId)).map((s) => ({ ...s, mix: undefined })),
  }
}
/** The sound that the speech model hears, and the table between its time and the timeline. */
export async function mono(p: Project, source: string, signal: AbortSignal) {
  signal.throwIfAborted()
  const clips = await prepareAudio(solo(p, source))
  signal.throwIfAborted()
  if (!clips.length) throw new NoSpeechError('No readable audio on this source. Choose another track.')
  const duration = Math.min(
    p.duration,
    clips.reduce((end, c) => Math.max(end, c.end), 0),
  )
  if (!duration) throw new NoSpeechError('Add some speech to the timeline first.')
  const table = stretches(voices(clips), p.duration)
  const result = await renderNatural(clips, table, 1, rate, duration)
  return { samples: result.getChannelData(0), table }
}
// Split at pauses, using a quiet boundary near 25 s for continuous speech.
// Surround each utterance with context, but keep cue times on the original clock.
export function speechWindows(samples: Float32Array) {
  const step = rate / 50
  const levels = new Float32Array(Math.ceil(samples.length / step))
  let peak = 0
  for (let k = 0; k < levels.length; k++) {
    let power = 0
    const end = Math.min((k + 1) * step, samples.length)
    for (let i = k * step; i < end; i++) power += samples[i] ** 2
    levels[k] = Math.sqrt(power / step)
    peak = Math.max(peak, levels[k])
  }
  const threshold = Math.max(0.0008, peak * 0.023)
  const spans: Interval[] = []
  let first = -1,
    last = -1
  const push = (a: number, b: number) => {
    if (b - a < 6) return
    const start = a * step,
      end = Math.min(samples.length, (b + 1) * step)
    spans.push({ from: Math.max(0, start - 3200), to: Math.min(samples.length, end + 3200), start, end })
  }
  for (let k = 0; k < levels.length; k++) {
    if (levels[k] < threshold) continue
    if (first !== -1 && k - last > 30) {
      push(first, last)
      first = -1
    }
    if (first === -1) first = k
    if (k - first >= 1250) {
      let boundary = k
      for (let j = k - 1; j > k - 150; j--) if (levels[j] < levels[boundary]) boundary = j
      push(first, boundary - 1)
      first = boundary
    }
    last = k
  }
  if (first >= 0) push(first, last)
  return spans
}
/** Whether a place in a text lies inside a number or a time, as in 9.30, 1,000, 10 000 or 9 a.m. */
const inNumber = (text: string[], at: number) =>
  /\d[.,:]? ?$/.test(text.slice(Math.max(0, at - 3), at).join('')) && /^[.,:]? ?(\d|[ap]\.?m\b)/i.test(text.slice(at, at + 6).join(''))
function phrases(text: string) {
  const parts: string[] = []
  for (const line of text.trim().split(/(?<=[.!?。！？])(?<!\.(?=[a-z\d]))\s*/iu)) {
    let rest = Array.from(line)
    while (rest.length > 68) {
      let cut = rest.lastIndexOf(' ', 66)
      while (cut >= 24 && inNumber(rest, cut)) cut = rest.lastIndexOf(' ', cut - 1)
      if (cut < 24) {
        cut = 56
        while (cut > 24 && inNumber(rest, cut)) cut--
      }
      parts.push(rest.splice(0, cut).join('').trim())
    }
    if (rest.length) parts.push(rest.join('').trim())
  }
  return parts.filter(Boolean)
}
export function toCaptions(results: Result[], duration: number): TextCue[] {
  const captions: TextCue[] = []
  const ms = (t: number) => Math.round(1000 * t) / 1000
  for (const [index, { window: w, chunks }] of results.entries()) {
    for (const [i, chunk] of chunks.entries()) {
      const pieces = phrases(chunk.text)
      const offset = w.from / rate
      const start = Math.max(
        w.start / rate - 0.06,
        offset + (chunk.timestamp[0] ?? 0),
        captions.at(-1)?.end ?? 0,
      )
      const voiceEnd = w.end / rate
      let modelEnd = offset + (chunk.timestamp[1] ?? chunks[i + 1]?.timestamp[0] ?? (w.to - w.from) / rate)
      const tail = voiceEnd - modelEnd
      // A nearby acoustic boundary can preserve the last syllables of an isolated utterance.
      if (
        chunks.length === 1 &&
        results[index + 1]?.window.start !== w.end &&
        modelEnd - start >= 0.04 &&
        tail > 0.14 &&
        tail <= 0.5
      ) {
        modelEnd = voiceEnd
      }
      const end = Math.min(duration, voiceEnd + 0.14, modelEnd)
      if (!pieces.length || end - start < 0.04) continue
      const total = pieces.reduce((n, s) => n + s.length, 0)
      let cursor = start
      for (const piece of pieces) {
        const until = cursor + ((end - start) * piece.length) / total
        if (ms(until) > ms(cursor))
          captions.push({ id: uid(), kind: 'caption', start: ms(cursor), end: ms(until), text: piece })
        cursor = until
      }
    }
  }
  return captions
}
export async function recognize(
  p: Project,
  source: string,
  language: string,
  signal: AbortSignal,
  progress: (s: Progress) => void,
  model: SpeechModel = 'tiny',
) {
  if (typeof OfflineAudioContext === 'undefined' || typeof WebAssembly === 'undefined')
    throw Error('Use current Chrome on Mac or Windows for on-device captions.')
  progress({ fraction: 0, label: 'Preparing local audio' })
  const { samples, table } = await mono(p, source, signal)
  signal.throwIfAborted()
  const windows = speechWindows(samples)
  if (!windows.length) throw new NoSpeechError('No speech detected. Check the selected track and its timing.')
  const worker = new Worker('/mattcut/speech/recognize.js', { type: 'module' })
  let onAbort: (() => void) | undefined
  try {
    const results = await new Promise<Result[]>((resolve, reject) => {
      onAbort = () => reject(signal.reason)
      signal.addEventListener('abort', onAbort, { once: true })
      worker.onerror = () => reject(Error('Speech engine unavailable. Reconnect to load it, or try Chrome.'))
      worker.onmessage = ({ data }) => {
        if (data.type === 'progress') progress(data)
        if (data.type === 'done') resolve(data.results)
        if (data.type === 'error')
          reject(Error('Cannot start local transcription. Check the model download and available memory.'))
      }
      worker.postMessage({ samples, windows, language, model }, [samples.buffer])
    })
    const cues = cuesOnTimeline(table, toCaptions(results, toNatural(table, p.duration)))
    if (!cues.length) throw new NoSpeechError('No speech recognized. Try another audio source or language.')
    return cues
  } finally {
    if (onAbort) signal.removeEventListener('abort', onAbort)
    worker.terminate()
  }
}
