import type { AudioItem } from '../audio'
import { footage, shotsOf, timelines } from '../compounds'
import { defaultMarkerColor } from '../markers'
import { exportDimensions, type Segment } from '../model'
import { defaultsOf } from '../new-project'
import { clock, type Project } from '../project'
import { speedOf, visualDefaults } from '../render-composition'
import { allItems, isAudio, isShot, type AnyItem } from '../selection'
import { currentSequence, sequenceList } from '../sequences'
import { titleStyle, type TextCue } from '../titles'
import { trackRows } from '../tracks'
import { rounded, type Command } from './command'

type Settings = Record<string, unknown>
type ItemState = Settings & { id: string; kind: string; start: number; end: number }
/** Only what is set and differs from the default. A flag without a default is off. */
const differing = (settings: object, defaults: Settings = {}): Settings =>
  Object.fromEntries(Object.entries(settings).filter(([key, value]) => value !== undefined && value !== (defaults[key] ?? false)))

/** The part of the source that is used. It begins at 0 and ends with the source unless it says something else. */
const part = (offset: number, length: number, duration?: number) => {
  const from = rounded(offset), to = rounded(offset + length)
  return { ...(from && { from }), ...(to !== rounded(duration ?? -1) && { to }) }
}
const mixOf = ({ mix = {} }: Pick<AudioItem, 'mix'>) => differing(mix, { volume: 1, fadeIn: 0, fadeOut: 0 })
function shotState(p: Project, { id: _, start, end, clipId, offset, visual = {}, visualKeyframes, mix, speed: __, transition = p.transition, transitionDuration, ...more }: Segment): Settings {
  const clip = p.clips.find(({ id }) => id === clipId), speed = speedOf({ speed: __ } as Segment)
  return {
    source: { id: clipId, name: clip?.name },
    ...(clip?.kind !== 'image' && part(offset, (end - start) * speed, clip?.duration)),
    ...differing({ speed }, { speed: 1 }), ...(!more.track && transition !== 'cut' && { transition, ...differing({ transitionDuration }) }),
    ...mixOf({ mix }), ...differing(visual, visualDefaults), ...differing(more),
    ...(visualKeyframes?.length && { visualKeyframes: visualKeyframes.map((key) => ({ ...key, time: rounded(key.time) })) }),
  }
}
function soundState({ id: _, start, end, file: __, name, offset, mix, speed = 1, sourceDuration, ...more }: AudioItem): Settings {
  return { source: { name }, ...part(offset, (end - start) * speed, sourceDuration), ...differing({ speed }, { speed: 1 }), ...mixOf({ mix }), ...differing(more) }
}
const textState = ({ id: _, start: __, end: ___, kind, ...more }: TextCue): Settings => differing(more, titleStyle({ kind } as TextCue))

function itemState(p: Project, item: AnyItem): ItemState {
  const kind = isShot(item) ? (p.clips.find(({ id }) => id === item.clipId)?.kind ?? 'video') : isAudio(item) ? 'audio' : item.kind
  const { track: _, ...settings } = isShot(item) ? shotState(p, item) : isAudio(item) ? soundState(item) : textState(item)
  return { id: item.id, kind, start: rounded(item.start), end: rounded(item.end), ...settings }
}

export function stateOf(p: Project, revision: number) {
  const { id, name, compound, multicam } = currentSequence(p), items = allItems(p).sort((a, b) => a.start - b.start)
  const used = new Set(timelines(p).flatMap(({ timeline }) => shotsOf(timeline).map(({ clipId }) => clipId)))
  const { stillSeconds, frameStep, ratio, resolution, fps, magnet, follow } = defaultsOf(p)
  return {
    id: p.id, name: p.name, revision, ratio, resolution, fps, duration: rounded(p.duration), stillSeconds, frameStep, magnet, follow,
    timeline: { id, name, ...(compound && { compound }), ...(multicam && { multicam }) },
    timelines: sequenceList(p),
    tracks: trackRows(p.tracks).map(({ track: { id, kind, ...flags }, name }) => ({
      id, name, kind, ...differing(flags), items: items.filter((item) => (item.track ?? 'main') === id).map((item) => itemState(p, item)),
    })),
    media: footage(p).map(({ id, name, kind, duration, width, height, offline }) =>
      ({ id, name, kind, duration: rounded(duration), width, height, offline: !!offline, used: used.has(id) })),
    music: p.song && { name: p.song.name, duration: rounded(p.song.buffer.duration), bpm: rounded(p.song.analysis.bpm), beats: p.beats.length },
    markers: (p.markers ?? []).map((time) => {
      const { name = '', color = defaultMarkerColor } = p.markerDetails?.find((one) => one.time === time) ?? {}
      return { time: rounded(time), name, color }
    }),
  }
}
export type State = ReturnType<typeof stateOf>

export const short = (id: string) => id.slice(0, 8)
const lineLimit = 199
/** The first lines, and how many of the others hold something. */
function cut(lines: string[], limit: number, what: string, counts: (line: string) => boolean = () => true) {
  if (lines.length <= limit) return lines
  const shown = lines.slice(0, Math.max(0, limit - 1))
  return [...shown, `  ${lines.slice(shown.length).filter(counts).length} more ${what} left out. Use --json for all of them.`]
}
function itemLine({ id, kind, start, end, source, text, ...more }: ItemState) {
  const what = source ? (source as { name: string }).name : JSON.stringify(String(text).replace(/\s+/g, ' ').slice(0, 60))
  const settings = Object.entries(more).map(([key, value]) =>
    value === true ? key : key === 'group' ? `group ${short(value as string)}` : Array.isArray(value) ? `${key} ${value.length}` : typeof value === 'object' ? key : `${key} ${typeof value === 'number' ? rounded(value) : JSON.stringify(value).slice(1, -1).slice(0, 40)}`)
  return `  ${short(id)}  ${start} - ${end}  ${kind}  ${what}${settings.length ? '  ' + settings.join(', ') : ''}`
}
/** The state as short text. Ids can be typed as they stand there. */
export function stateText(state: State): string {
  const { width, height } = exportDimensions(state.ratio, state.resolution), on = Object.entries(state.follow).filter(([, value]) => value).map(([key]) => key)
  const minutes = (time: number) => (time < 60 ? '' : ` (${clock(time)})`)
  const head = [
    `${state.name || 'Untitled edit'}  ${short(state.id)}  revision ${state.revision}`,
    `${state.ratio}, ${width} x ${height}, ${state.fps} fps, ${state.duration} s${minutes(state.duration)}`,
    `Stills ${state.stillSeconds} s, frame step ${state.frameStep}, magnet ${state.magnet ? 'on' : 'off'}, linked items: ${on.join(', ') || 'none'}`,
    `Timeline: ${state.timeline.name}${state.timeline.compound ? ' (compound clip)' : ''}` + (state.timelines.length > 1 ? `, of ${state.timelines.length}` : ''),
    state.music ? `Music: ${state.music.name}, ${state.music.duration} s, ${state.music.bpm} BPM, ${state.music.beats} beats` : 'Music: none',
  ]
  const rows = state.tracks.flatMap(({ items, name, id, kind: _, ...flags }) =>
    [`${name}  ${short(id)}${Object.keys(flags).map((flag) => ', ' + flag).join('')}`, ...(items.length ? items.map(itemLine) : ['  empty'])])
  const media = state.media.map(({ id, name, kind, duration, width, height, offline, used }) =>
    `  ${short(id)}  ${kind}  ${name}  ${kind === 'video' ? duration + ' s, ' : ''}${width} x ${height}${offline ? ', offline' : ''}${used ? '' : ', not used'}`)
  const markers = state.markers.map(({ time, name, color }) => `  ${time}${name && '  ' + name.replace(/\s+/g, ' ')}  ${color}`)
  const full = head.length + rows.length + media.length + markers.length + 2 > lineLimit
  const bin = media.length ? ['Media', ...cut(media, full ? 40 : Infinity, 'sources')] : ['Media: none']
  const marks = markers.length ? ['Markers', ...cut(markers, full ? 20 : Infinity, 'markers')] : []
  const isItem = (line: string) => line.startsWith('  ') && line !== '  empty'
  return [...head, ...cut(rows, lineLimit - head.length - bin.length - marks.length, 'items', isItem), ...bin, ...marks].join('\n')
}

export const state: Command = {
  name: 'state',
  about: 'Shows the project with its tracks, items, media and markers.',
  details: [
    'Items show only what differs from the default. "from" and "to" are the part of the source that is used: without them it begins at 0 and ends with the source.',
    'Times are in seconds.',
  ],
  examples: ['mattcut state --project current', 'mattcut state --project current --json'],
  parameters: [],
  changes: false,
  guide: {
    read: 'Read the project with state. The ids of items, media and tracks come from there. Their first 8 characters are enough.',
    look: 'Read state again to see the result.',
  },
  read: stateOf,
  text: stateText,
}
