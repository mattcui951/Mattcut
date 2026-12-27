import { prepareAudio, renderNatural, voices, type AudioItem } from './audio'
import type { Segment } from './model'
import { cuesOnTimeline, stretches, toNatural, type Stretch } from './natural'
import { emptyAnalysis, type Project } from './project'
import { NoSpeechError, solo, speechSources, type Progress } from './speech'
import type { TextCue } from './titles'
import { heard } from './tracks'

type Source = { id: string; label: string }
type Recording = Source & { audio: AudioItem[]; clips: Set<string> }
export type OverlapInput = { mode: 'tracks'; sources?: string[] } | { mode: 'stereo'; source: string }
type Transcribe = (project: Project, source: string, progress: (status: Progress) => void) => Promise<TextCue[]>

function audible(project: Project, range: AudioItem | Segment) {
  const volume = range.mix?.volume ?? 1
  return (
    !range.mix?.mute &&
    (!Number.isFinite(volume) || volume > 0) &&
    Math.max(0, range.start) < Math.min(project.duration, range.end)
  )
}

function recordings(project: Project): Recording[] {
  const { segments, overlays, audio } = heard(project)
  const names = new Map(speechSources(project).map(({ id, label }) => [id, label]))
  // Timeline splits and detached camera audio share the original File.
  const groups = new Map<File, Recording>()
  const add = (file: File, id: string, label: string) => {
    const group = groups.get(file) ?? { id, label: names.get(id) ?? label, audio: [], clips: new Set<string>() }
    groups.set(file, group)
    return group
  }
  for (const item of audio) {
    if (audible(project, item)) add(item.file, 'audio:' + item.id, item.name).audio.push(item)
  }
  const used = new Set(
    [...segments, ...overlays]
      .filter((segment) => audible(project, segment))
      .map((segment) => segment.clipId),
  )
  for (const clip of project.clips) {
    if (clip.kind === 'video' && clip.file && !clip.offline && used.has(clip.id)) {
      add(clip.file, 'clip:' + clip.id, 'Video · ' + clip.name).clips.add(clip.id)
    }
  }
  return [...groups.values()]
}

export function overlapSources(project: Project): Source[] {
  return recordings(project).map(({ id, label }) => ({ id, label }))
}

function isolate(project: Project, recording: Recording, cameraOnly = false): Project {
  const { segments, overlays } = heard(project)
  const keep = (segment: Segment) => recording.clips.has(segment.clipId) && audible(project, segment)
  return {
    ...solo({ ...project, segments: segments.filter(keep), overlays: overlays.filter(keep) }, 'camera'),
    audio: cameraOnly ? [] : recording.audio.map((item) => ({ ...item, mix: undefined })),
  }
}

function stereoProject(project: Project, groups: Recording[], source: string): Project {
  if (source === 'song' && project.song) return solo(project, source)
  if (source === 'camera') {
    const cameras = groups.filter((recording) => recording.clips.size > 0)
    if (cameras.length === 1) return isolate(project, cameras[0], true)
    throw Error('Select one video recording to split its left and right channels.')
  }
  const recording = groups.find(
    ({ id, audio, clips }) =>
      id === source ||
      audio.some((item) => source === 'audio:' + item.id) ||
      (source.startsWith('clip:') && clips.has(source.slice(5))),
  )
  if (!recording) throw Error('Select an audible recording to split its left and right channels.')
  return isolate(project, recording)
}

const speechRate = 16000

async function renderStereo(project: Project, signal: AbortSignal) {
  if (typeof OfflineAudioContext === 'undefined')
    throw Error('Use current Chrome on Mac or Windows for on-device captions.')
  const clips = await prepareAudio(project)
  signal.throwIfAborted()
  if (!clips.length) throw Error('No readable audio on this source. Choose another recording.')
  if (clips.some(({ buffer }) => buffer.numberOfChannels !== 2))
    throw Error('Choose a stereo recording with a separate microphone on each channel.')
  const duration = Math.min(project.duration, clips.reduce((end, clip) => Math.max(end, clip.end), 0))
  if (!Number.isFinite(duration) || duration <= 0) throw Error('Add some speech to the timeline first.')
  const table = stretches(voices(clips), project.duration)
  const buffer = await renderNatural(clips, table, 2, speechRate, duration)
  signal.throwIfAborted()
  const left = buffer.getChannelData(0)
  const right = buffer.getChannelData(1)
  let leftEnergy = 0
  let rightEnergy = 0
  let similarity = 0
  for (let i = 0; i < left.length; i++) {
    leftEnergy += left[i] ** 2
    rightEnergy += right[i] ** 2
    similarity += left[i] * right[i]
  }
  if (Math.min(leftEnergy, rightEnergy) === 0)
    throw Error('One stereo channel is silent. Choose a recording with a microphone on each channel.')
  // Dual mono can have different gain or inverted polarity between channels.
  if (similarity ** 2 >= 0.995 ** 2 * leftEnergy * rightEnergy)
    throw Error('Both stereo channels carry the same audio. Choose a recording with separate left and right microphones.')
  return { buffer, table }
}

export async function recognizeOverlap(
  project: Project,
  input: OverlapInput,
  signal: AbortSignal,
  progress: (status: Progress) => void,
  transcribe: Transcribe,
): Promise<TextCue[]> {
  signal.throwIfAborted()
  const groups = recordings(project)
  const selected = input.mode === 'tracks' ? input.sources : undefined
  const tracks = selected ? groups.filter(({ id }) => selected.includes(id)) : groups
  if (input.mode === 'tracks') {
    if (selected?.some((id) => !tracks.some((track) => track.id === id)))
      throw Error('An audio source is no longer audible. Choose the recordings again.')
    if (tracks.length < 2) throw Error('Choose at least two audible, separate recordings.')
  }
  let stereo: { buffer: AudioBuffer; table: Stretch[] } | undefined
  if (input.mode === 'stereo') {
    progress({ label: 'Preparing left and right audio', fraction: 0 })
    stereo = await renderStereo(stereoProject(project, groups, input.source), signal)
  }
  const cues: TextCue[] = []
  const count = stereo ? 2 : tracks.length
  for (let i = 0; i < count; i++) {
    signal.throwIfAborted()
    const speaker = 'Speaker ' + (i + 1)
    const label = stereo ? (i === 0 ? 'Left channel' : 'Right channel') : tracks[i].label
    let isolated: Project
    if (stereo) {
      const { length, sampleRate } = stereo.buffer
      const buffer = new AudioBuffer({ numberOfChannels: 1, length, sampleRate })
      buffer.copyToChannel(stereo.buffer.getChannelData(i), 0)
      // This sound already has its natural speed, so its captions come back in natural time.
      isolated = {
        ...solo(project, 'song'),
        duration: toNatural(stereo.table, project.duration),
        song: { name: label, buffer, analysis: emptyAnalysis },
      }
    } else {
      isolated = isolate(project, tracks[i])
    }
    try {
      const result = await transcribe(isolated, stereo ? 'song' : 'mix', (status) =>
        progress({ label: `${label} · ${status.label}`, fraction: (i + status.fraction) / count }),
      )
      signal.throwIfAborted()
      cues.push(...(stereo ? cuesOnTimeline(stereo.table, result) : result).map((cue) => ({ ...cue, speaker, hideSpeaker: false })))
    } catch (error) {
      signal.throwIfAborted()
      if (!(error instanceof NoSpeechError)) throw error
    }
  }
  if (!cues.length) throw new NoSpeechError('No speech recognized on the selected recordings.')
  return cues.sort((a, b) => a.start - b.start)
}
