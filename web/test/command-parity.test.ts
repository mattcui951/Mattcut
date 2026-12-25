import assert from 'node:assert/strict'
import { test } from 'node:test'
import type { Values } from '../src/commands/command'
import { makeCompound, openCompound } from '../src/compounds'
import { blank, type Project } from '../src/project'
import { allItems, groupItems, updateItems, type AnyItem } from '../src/selection'
import { currentSequence } from '../src/sequences'
import { Session } from '../src/session'
import { patchTrack, settle } from '../src/tracks'
import * as old from './old-edits'
import { clip, shot, sound, title, track } from './session-example'
import { generator } from './signature-edits'

type Random = ReturnType<typeof generator>
const clips = [clip('video', 'video', 4.3), clip('other', 'video', 7), clip('photo', 'image', 5)]
/** A timeline with items of every kind, some of them grouped or locked, and sometimes with an open compound clip. */
function timeline(r: Random): Project {
  const magnet = r.chance(0.5), more = () => ({ ...(r.chance(0.2) && { speed: r.pick([0.5, 2]) }), ...(r.chance(0.3) && { mix: { fadeIn: 0.2, fadeOut: 0.3 } }) })
  const names = clips.map(({ id }) => id)
  let at = 0, ids = 0
  const id = () => 'item' + ids++, span = (): [number, number] => { const start = r.between(0, 14); return [start, start + r.between(0.2, 5)] }
  const segments = Array.from({ length: 6 }, () => {
    if (!magnet && r.chance(0.3)) at += r.between(0.05, 2)
    return shot(id(), at, at += r.between(0.1, 4), { clipId: r.pick(names), offset: r.between(0, 3), ...more(), ...(r.chance(0.2) && { transition: 'dissolve' }) })
  })
  const made: Project = {
    ...blank(), clips, magnet, segments, follow: { text: r.chance(0.7), audio: r.chance(0.7), overlay: r.chance(0.7) }, ...(r.chance(0.3) && { stillSeconds: 2 }),
    tracks: [track('main', 'main'), track('o1', 'overlay'), track('o2', 'overlay'), track('t1', 'title'), track('c1', 'caption'), track('a1', 'audio'), track('a2', 'audio')],
    overlays: Array.from({ length: 4 }, () => shot(id(), ...span(), { clipId: r.pick(names), track: r.pick(['o1', 'o2']), ...more() })),
    texts: Array.from({ length: 3 }, () => title(id(), ...span(), 't1')),
    audio: Array.from({ length: 3 }, () => sound(id(), ...span(), r.pick(['a1', 'a2']), { sourceDuration: 9, ...more() })),
  }
  let p = settle({ ...made, segments: [], overlays: [], texts: [], audio: [] }, made)
  p = { ...p, duration: Math.max(...allItems(p).map(({ end }) => end)) }
  const some = () => allItems(p).filter(() => r.chance(0.2)).map((item) => item.id)
  p = groupItems(p, some())
  if (r.chance(0.3)) {
    const { project, id } = makeCompound(p, [p.segments[2].id])
    p = project
    if (r.chance(0.5)) p = openCompound(p, p.segments.find((one) => one.id === id)!, 0)
  }
  return r.chance(0.5) ? p : lock(r, p)
}
const lock = (r: Random, p: Project) =>
  r.chance(0.5) ? patchTrack(p, r.pick(p.tracks).id, { locked: true }) : updateItems(p, [r.pick(allItems(p)).id], (item) => ({ ...item, locked: true }))
/** The project as text, with sorted fields and new ids named by the order in which they appear. */
function content(p: Project, known: Set<string>) {
  const ids = new Map<string, string>()
  return JSON.stringify(p, (_, value) => {
    if (value instanceof File) return value.name
    if (value && typeof value === 'object' && !Array.isArray(value)) return Object.fromEntries(Object.entries(value).sort(([a], [b]) => (a < b ? -1 : 1)))
    if (typeof value !== 'string' || known.has(value) || !/^[\da-f]{8}-[\da-f]{4}-/.test(value)) return value
    if (!ids.has(value)) ids.set(value, 'new ' + ids.size)
    return ids.get(value)
  })
}
const idsIn = (p: Project) => new Set(JSON.stringify(p).match(/[\da-f]{8}-[\da-f]{4}-[\da-f-]+/g))

type Edit = { kind: string; before: (p: Project) => Project; command: string; values: Values }
function randomEdit(r: Random, p: Project): Edit | undefined {
  const items = allItems(p), item = r.pick(items) as AnyItem | undefined, clipId = r.pick(clips).id
  if (!item) return { kind: 'add', before: (q) => old.insert(q, clipId), command: 'add', values: { media: clipId } }
  const several = r.chance(0.4) ? [...new Set([item.id, r.pick(items).id, r.pick(items).id])] : [item.id]
  const inside = item.start + (item.end - item.start) * r.next(), time = r.chance(0.5) ? r.between(0, p.duration * 1.1) : inside
  const edge = r.pick(['start', 'end'] as const), ripple = r.chance(0.5), by = r.pick([-5, -1, 1, 5]) / 30, up = r.chance(0.5)
  return r.pick<() => Edit | undefined>([
    () => ({ kind: 'split', before: (q) => old.split(q, several, time), command: 'split', values: { item: several, at: time } }),
    () => ({ kind: 'split all', before: (q) => old.cut(q, time), command: 'split', values: { all: true, at: time } }),
    // The buttons keep the time inside the item.
    () => ({ kind: `trim ${edge}${ripple ? ' ripple' : ''}`, before: (q) => old.trim(q, item, edge, inside, ripple), command: 'trim', values: { item: item.id, [edge]: inside, ripple } }),
    () => {
      const selected = r.pick(p.segments), i = p.segments.indexOf(selected), other = p.segments[i + (up ? 1 : -1)]
      if (!selected || selected.locked || !other || other.locked) return
      return { kind: 'swap', before: (q) => old.move(q, selected, up ? 1 : -1), command: 'move', values: { item: selected.id, swap: up ? 'next' : 'previous' } }
    },
    () => ({ kind: 'nudge', before: (q) => old.nudge(q, several, by), command: 'move', values: { item: several, by } }),
    () => ({ kind: up ? 'up' : 'down', before: (q) => old.toTrack(q, several, up ? 1 : -1), command: 'move', values: { item: several, track: up ? 'up' : 'down' } }),
    () => ({ kind: 'delete', before: (q) => old.remove(q, several), command: 'delete', values: { item: several } }),
    () => ({ kind: 'add', before: (q) => old.insert(q, clipId), command: 'add', values: { media: clipId } }),
    () => ({ kind: 'overlay', before: (q) => old.overlay(q, clipId, time), command: 'add', values: { media: clipId, overlay: true, at: time >= p.duration ? 0 : time } }),
    ...(r.chance(0.05) ? [() => ({ kind: 'media remove', before: (q: Project) => old.removeSource(q, clipId), command: 'media remove', values: { media: clipId } })] : []),
  ])()
}

test('20,000 random edits give the same projects and the same refusals as before the commands', async (t) => {
  const r = generator(20261224), done = new Map<string, number>(), refused = new Map<string, number>(), seen = { magnet: 0, locked: 0, group: 0, inside: 0, linked: 0 }
  const session = new Session(() => Promise.resolve())
  let project = blank(), left = 0
  for (let count = 0; count < 20_000;) {
    if (!left--) {
      project = timeline(r)
      left = 25
    }
    // Opening would leave the compound clip, so the project comes in as an edit.
    session.open(blank())
    session.edit(session.project, { ...project, activeSequence: { ...currentSequence(project) } })
    const p = session.project, edit = randomEdit(r, p)
    if (!edit || !p.clips.some(({ id }) => id === edit.values.media || !edit.values.media)) continue
    count++
    let expected: Project | undefined, message = ''
    try {
      expected = edit.before(p)
    } catch (error) {
      ({ message } = error as Error)
    }
    const { revision } = session
    const failed = await session.run(edit.command, edit.values).then(() => '', (error: Error) => error.message)
    assert.equal(failed, message, `${count}: ${edit.kind}`)
    const known = idsIn(p)
    const now = content(session.project, known), wanted = content(expected ?? p, known)
    if (now !== wanted) {
      const from = [...now].findIndex((letter, i) => letter !== wanted[i])
      assert.fail(`${count}: ${edit.kind}: ...${now.slice(from - 80, from + 80)}... instead of ...${wanted.slice(from - 80, from + 80)}...`)
    }
    assert.equal(session.revision, revision + Number(!!expected && content(expected, known) !== content(p, known)), `${count}: ${edit.kind}`)
    const counts = expected ? done : refused
    counts.set(edit.kind, (counts.get(edit.kind) ?? 0) + 1)
    if (expected) {
      seen.magnet += Number(p.magnet)
      seen.locked += Number(p.tracks.some(({ locked }) => locked) || allItems(p).some(({ locked }) => locked))
      seen.group += Number(allItems(p).some(({ group }) => group))
      seen.inside += Number(!!currentSequence(p).compound)
      seen.linked += Number(Object.values(p.follow).some(Boolean))
    }
    project = session.project
  }
  t.diagnostic(JSON.stringify({ done: Object.fromEntries(done), refused: Object.fromEntries(refused), seen }))
  for (const kind of ['split', 'split all', 'trim start', 'trim end', 'trim start ripple', 'trim end ripple', 'swap', 'nudge', 'up', 'down', 'delete', 'add', 'overlay'])
    assert.ok((done.get(kind) ?? 0) > 100, kind)
  assert.ok(Object.values(seen).every((times) => times > 500))
})
