// Finished pictures of the timeline, rendered ahead in parts. A part counts only while everything that it shows is the same.
import { useEffect, useSyncExternalStore } from 'react'
import { addJobs, cacheState, isHeld, openCache, wantFiles } from './cache'
import { fileKey, knownKey } from './file-key'
import { exportScene } from './export-client'
import { defaultVideoBitrate, type Clip, type Resolution, type Scene } from './model'
import { clock, type Media, type Project } from './project'
import { previewDimensions } from './render'
import { partsOf, Signer, type Part } from './signatures'

const slice = 8
/** The parts of the open timeline with the names of their files. A name is missing until it is worked out. */
type Table = { scene: Project; parts: Part[]; names: (string | undefined)[]; ready: Promise<void> }
let table: Table | undefined
let known: readonly (string | undefined)[] = []
const listeners = new Set<() => void>()
const subscribe = (listener: () => void) => {
  listeners.add(listener)
  return () => {
    listeners.delete(listener)
  }
}
function tell() {
  known = [...(table?.names ?? [])]
  for (const listener of listeners) listener()
}
/** Renders again when more names are known. */
export const usePartNames = () => useSyncExternalStore(subscribe, () => known)

const sizeOf = (p: Project) => previewDimensions(p.ratio, p.resolution ?? 720, 'auto')
const heightOf = (p: Project) => Math.min(p.resolution ?? 720, 1080) as Resolution
const keyOf = (clip: Clip) => {
  const { file, offline, url } = clip as Media
  return offline ? undefined : file ? knownKey(file) : url
}

/** Whether two states of a project draw the same, told without a look inside the lists. */
function sameDrawing(a: Project, b: Project) {
  const fields = ['clips', 'segments', 'overlays', 'texts', 'tracks', 'otherSequences', 'transition', 'zoom', 'duration', 'ratio', 'fps', 'resolution', 'background', 'canvasFill'] as const
  const flashes = (p: Project) => p.transition === 'flash' || p.segments.some(({ transition }) => transition === 'flash')
  return a.id === b.id && fields.every((field) => a[field] === b[field]) && (a.beats === b.beats || !(b.zoom || flashes(b)))
}

let held = false
if (typeof window !== 'undefined') {
  window.addEventListener('pointerdown', () => (held = true), true)
  for (const event of ['pointerup', 'pointercancel', 'blur']) window.addEventListener(event, () => (held = false), true)
}
/** Lets the page work, and waits while a pointer is down. */
const rest = async () => {
  do await new Promise((later) => setTimeout(later, held ? 50 : 0))
  while (held)
}

/** Works out the signatures, those from the playhead on first. */
async function sign(mine: Table, time: number) {
  const { scene, parts, names } = mine
  await openCache()
  await Promise.allSettled(scene.clips.flatMap(({ file }) => (file ? [fileKey(file)] : [])))
  await rest()
  if (table !== mine) return
  let began = performance.now()
  const signer = new Signer(scene, keyOf, sizeOf(scene))
  const now = parts.findLastIndex(({ start }) => start <= time)
  for (const { index } of [...parts.slice(Math.max(0, now)), ...parts.slice(0, Math.max(0, now))]) {
    if (performance.now() - began > slice / 2) {
      tell()
      await rest()
      if (table !== mine) return
      began = performance.now()
    }
    const signature = await signer.signature(parts[index])
    if (table !== mine) return
    names[index] = signature && 'render-' + signature
  }
  wantFiles('render', names.flatMap((name) => name ?? []))
  tell()
}
function follow(p: Project, time: number) {
  if (table && sameDrawing(table.scene, p)) {
    table.scene = p
    return
  }
  const parts = partsOf(p), mine: Table = { scene: p, parts, names: parts.map(() => undefined), ready: Promise.resolve() }
  table = mine
  tell()
  mine.ready = sign(mine, time)
}
/** Keeps track of the parts of a project as it plays. Call it before the player, which asks for them. */
export function useParts(p: Project, playhead: { current: number }) {
  useEffect(() => follow(p, playhead.current), [p])
}

/** The rendered part that shows this time, if it is current and has enough pixels. */
export function partAt(scene: Scene, time: number, width: number, height: number) {
  if (table?.scene !== scene) return
  const part = table.parts.findLast(({ start }) => start <= time + 1e-6), name = part && table.names[part.index], size = sizeOf(table.scene)
  if (name && size.width >= width && size.height >= height && isHeld(name)) return { name, start: part.start, end: part.end }
}

async function settled() {
  let mine: Table | undefined
  while (mine !== table) await (mine = table)?.ready
  return mine
}
const applies = async (name: string) => !!(await settled())?.names.includes(name)

/** Renders the parts that a stretch touches and that are missing. */
export async function renderParts(start: number, end: number, report: (message: string) => void, offline: string) {
  const mine = await settled()
  if (!mine) return
  const { scene, parts, names } = mine
  const touched = parts.filter((part) => part.start < end - 1e-6 && part.end > start + 1e-6)
  if (touched.some(({ index }) => !names[index])) report(offline)
  const plain = exportScene(scene), height = heightOf(scene), bitrate = defaultVideoBitrate(height) * 2
  let told = false
  const failed = (message: string) => {
    if (message) report(message)
    else if (!told) report('This part has media that cannot be rendered ahead. It still plays.')
    told ||= !message
  }
  addJobs(touched.flatMap(({ index, start, end, frames }) => {
    const name = names[index], bytes = ((bitrate * (end - start)) / 8) * 1.1
    return !name || cacheState().entries.has(name) ? [] : [{
      name, kind: 'render' as const, label: 'Rendered part · ' + clock(start), bytes,
      request: () => ({ type: 'part' as const, name, scene: plain, height, bitrate, frames, bytes }),
      applies: () => applies(name),
      failed: (message: string) => void applies(name).then((still) => still && failed(message)),
    }]
  }))
}
