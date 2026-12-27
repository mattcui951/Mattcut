import { tolerance } from './tracks'

/** Something that sounds, with its speed through all levels of compounds. `place` is smaller the nearer its track lies to the main one, level by level. */
export type Voice = { start: number; end: number; speed: number; place: number[]; music?: boolean }
/** A part of the timeline with one speed. The speech model hears it at the original speed, from `natural` on, so that part takes `speed` times as long there. */
export type Stretch = { start: number; natural: number; speed: number }

const near = (a: number, b: number) => Math.abs(a / b - 1) < 0.001
function closer(a: number[], b: number[]) {
  const level = a.findIndex((place, i) => place !== b[i])
  return level >= 0 && a[level] < b[level]
}
/** Speech at 1x is never made worse, and music decides only when it is alone. */
function speedAt(voices: Voice[], time: number) {
  const all = voices.filter(({ start, end }) => start <= time && time < end)
  const speech = all.filter(({ music }) => !music), heard = speech.length ? speech : all
  if (!heard.length || heard.some(({ speed }) => near(speed, 1))) return 1
  return heard.reduce((best, one) => (closer(one.place, best.place) ? one : best)).speed
}

/** Divides a timeline into stretches of one speed. */
export function stretches(voices: Voice[], duration: number): Stretch[] {
  const borders = [0, ...voices.flatMap(({ start, end }) => [start, end]).filter((time) => time > 0 && time < duration).sort((a, b) => a - b)]
  const table: Stretch[] = []
  for (const [i, start] of borders.entries()) {
    const end = borders[i + 1] ?? duration, last = table.at(-1)
    if (end - start < tolerance) continue
    const speed = speedAt(voices, (start + end) / 2)
    if (!last) table.push({ start: 0, natural: 0, speed })
    else if (!near(speed, last.speed)) table.push({ start, natural: toNatural(table, start), speed })
  }
  return table.length ? table : [{ start: 0, natural: 0, speed: 1 }]
}

export function toNatural(table: Stretch[], time: number) {
  const { start, natural, speed } = table.findLast((one) => one.start <= time) ?? table[0]
  return natural + (time - start) * speed
}
export function toTimeline(table: Stretch[], time: number) {
  const { start, natural, speed } = table.findLast((one) => one.natural <= time) ?? table[0]
  return start + (time - natural) / speed
}

type Cue = { start: number; end: number }
export const cuesInNatural = <C extends Cue>(table: Stretch[], cues: C[]): C[] =>
  cues.map((cue) => ({ ...cue, start: toNatural(table, cue.start), end: toNatural(table, cue.end) }))
export function cuesOnTimeline<C extends Cue>(table: Stretch[], cues: C[]): C[] {
  const place = (time: number) => Math.round(1000 * toTimeline(table, time)) / 1000
  return cues.map((cue) => ({ ...cue, start: place(cue.start), end: place(cue.end) })).filter(({ start, end }) => end > start)
}
