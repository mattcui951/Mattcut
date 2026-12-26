import { assertEditable } from '../editing'
import { moveItems, nudgeItems, placeItems, sharedKind, splitItems, stepItems, swapShots, trimEdge, trimTo, underPlayhead } from '../items'
import type { Project } from '../project'
import { allItems, removeItems, type AnyItem } from '../selection'
import { tolerance } from '../tracks'
import { CommandError, exactlyOne, rounded, type Command, type Outcome, type Parameter } from './command'
import { cutNote } from './media'
import { short } from './state'

const items: Parameter = { name: 'item', type: 'item', needed: true, repeated: true, about: 'The item. Repeat it for several, or separate the ids with commas.' }
const byId = (p: Project, id: string) => allItems(p).find((item) => item.id === id)!

const split: Command = {
  name: 'split',
  about: 'Cuts items in two at a time.',
  details: ['The left half keeps its id. The answer has the ids of the new right halves.', 'Of several items, those that do not reach over the time stay whole.'],
  examples: ['mattcut split --project current --item a1b2c3d4 --at 3.5', 'mattcut split --project current --all --at 1:02'],
  changes: true,
  parameters: [
    { ...items, needed: undefined },
    { name: 'all', type: 'switch', about: 'Cuts everything at this time that is not locked.' },
    { name: 'at', type: 'time', unit: 's', needed: true, about: 'Where to cut on the timeline.' },
  ],
  valid: (values) => exactlyOne(values, ['item', 'all']),
  apply(p, { item, at }) {
    const ids: string[] = item ?? underPlayhead(p, at), { project, rights } = splitItems(p, ids, at)
    return { project, ids: ids.flatMap((id) => rights.get(id) ?? []) }
  },
}

const trim: Command = {
  name: 'trim',
  about: 'Moves the start or the end of an item to a time.',
  details: [
    'An item can get shorter or longer. It stops at its neighbour on the track, and sound stops at the ends of its file.',
    'While the main track magnet is on, a shot on the main track keeps its start, and later shots move.',
  ],
  examples: ['mattcut trim --project current --item a1b2c3d4 --end 8.2', 'mattcut trim --project current --item a1b2c3d4 --start 2 --ripple'],
  changes: true,
  parameters: [
    { name: 'item', type: 'item', needed: true, about: 'The item.' },
    { name: 'start', type: 'time', unit: 's', about: 'The new start, as a time on the timeline before the trim.' },
    { name: 'end', type: 'time', unit: 's', about: 'The new end, as a time on the timeline.' },
    { name: 'ripple', type: 'switch', about: 'Closes the gap on the track that a shorter item leaves.' },
  ],
  valid: (values) => exactlyOne(values, ['start', 'end']),
  apply(p, { item: id, start, end, ripple }) {
    const item = byId(p, id), edge = start === undefined ? 'end' : 'start', time: number = start ?? end
    const follow = { own: [id], trimmed: edge === 'start' ? id : undefined }
    if (edge === 'start' ? time >= item.start : time <= item.end) {
      // The playhead stays on what is left of the item.
      const back = edge === 'start' && (ripple || (p.magnet && !item.track))
      return { project: trimTo(p, item, edge, time, ripple), follow, ids: [id], time: back ? item.start : edge === 'end' ? time - 0.001 : time }
    }
    if (ripple) throw new CommandError(2, '--ripple works only when the item gets shorter.')
    const project = trimEdge(p, item, edge, time), after = byId(project, id), length = after.end - after.start
    const reached = edge === 'start' ? item.end - length : item.start + length
    return {
      project, follow, ids: [id],
      notes: Math.abs(reached - time) > 0.0005 ? [`The ${edge} stops at ${rounded(reached)} s, because there is no more room or no more sound or picture.`] : [],
    }
  },
}

/** The chosen items from the earliest on. Their order on the command line makes no difference. */
const byTime = (p: Project, ids: string[]) => allItems(p).filter(({ id }) => ids.includes(id)).sort((a, b) => a.start - b.start)
/** Refuses a move by `dt` that would put one of these items, sorted by time, before 0. */
function keepInside([first]: AnyItem[], dt: number) {
  if (first && first.start + dt < -tolerance) throw Error(`Item ${short(first.id)} would start ${rounded(-first.start - dt)} s before the timeline, so nothing was moved.`)
}
/** With the magnet on, all items move by as much as the first shot that lands on the main track. */
function keepWithShot(p: Project, moving: AnyItem[], project: Project) {
  const landed = new Map(project.segments.map((shot) => [shot.id, shot])), lead = moving.find(({ id }) => landed.has(id))
  if (p.magnet && lead) keepInside(moving.filter(({ id }) => !landed.has(id)), landed.get(lead.id)!.start - lead.start)
}
/** Says when the magnet changed the distances between the moved items. */
function spacingNote(p: Project, moving: AnyItem[], project: Project) {
  const shifts = moving.map((item) => byId(project, item.id).start - item.start)
  return p.magnet && Math.max(...shifts) - Math.min(...shifts) > 0.0005
    ? ['The main track magnet is on, so the moved shots now stand side by side and their spacing was not kept.'] : []
}

function moveTo(p: Project, ids: string[], to?: number, track?: string): Outcome {
  const moving = byTime(p, ids), [first] = moving
  const placement = track === undefined ? undefined : placeItems(p, ids, first.id, { track })
  if (track !== undefined && !placement) throw Error('These items cannot go to that track.')
  const dt = to === undefined ? 0 : to - first.start
  const lead = moving.find((item) => (placement?.to.get(item.id) ?? item.track ?? 'main') === 'main'), cut = (lead?.start ?? 0) + dt
  const project = moveItems(p, ids, { dt, placement, cut })
  keepWithShot(p, moving, project)
  const several = project.segments.filter(({ id }) => ids.includes(id)).length > 1
  const notes = lead ? cutNote(p, cut, byId(project, lead.id).start, several) : []
  const stays = moving.every((item) => {
    const { start, track } = byId(project, item.id)
    return Math.abs(start - item.start) <= 0.0005 && track === item.track
  })
  if (notes.length && stays && moving.some((item) => item.track))
    notes[0] = `Nothing was moved, the other chosen items included: the main track magnet is on, and the cut nearest to ${rounded(cut)} s, where the ${several ? 'first shot' : 'shot'} would go, is where it already stands.`
  return { project, follow: { own: ids }, ids, notes: [...notes, ...spacingNote(p, moving, project)] }
}
const move: Command = {
  name: 'move',
  about: 'Moves items in time or to another track.',
  details: [
    '--to moves the earliest item to a time, and the others by as much, in whatever order they are listed. An item that lands on another one gets a new track.',
    'A move that would put an item before 0 is refused, and nothing changes.',
    'While the main track magnet is on, shots on the main track go to the nearest cut, side by side, and --by does not move them.',
    '--track up and --track down go to the next track. A track goes together with --to, or alone to keep the time.',
    'Linked items that are not locked go along with the shot of the main track in which they start, and the answer names them. state shows which kinds are linked: text means titles and captions.',
  ],
  examples: [
    'mattcut move --project current --item a1b2c3d4 --to 12.5', 'mattcut move --project current --item a1b2c3d4,e5f6a7b8 --by -0.5',
    'mattcut move --project current --item a1b2c3d4 --swap next', 'mattcut move --project current --item a1b2c3d4 --track "Overlay 2" --to 3',
  ],
  changes: true,
  parameters: [
    items,
    { name: 'to', type: 'time', unit: 's', about: 'Where the earliest of the items starts. The others keep their distance to it.' },
    { name: 'by', type: 'number', unit: 'seconds', about: 'How far to move. A negative number moves back. Items stop at their neighbours.' },
    { name: 'swap', type: 'choice', choices: ['next', 'previous'], about: 'Changes places with the next or previous shot of the main track.' },
    { name: 'track', type: 'track', choices: ['up', 'down'], about: 'Another track, by its id or its name, or up or down.' },
  ],
  valid({ item, to, by, swap, track }) {
    const step = track === 'up' || track === 'down'
    if (to !== undefined && track !== undefined && !step && by === undefined && swap === undefined) return
    exactlyOne({ to, by, swap, track }, ['to', 'by', 'swap', 'track'])
    if (swap && item.length > 1) throw new CommandError(2, '--swap moves one shot.')
  },
  apply(p, { item: ids, to, by, swap, track }) {
    if (by !== undefined) {
      const project = nudgeItems(p, ids, by)
      keepInside(byTime(p, ids), by)
      const done = byId(project, ids[0]).start - byId(p, ids[0]).start
      return { project, follow: { own: ids }, ids, notes: Math.abs(done - by) > 0.0005 ? [`Moved by ${rounded(done)} s, because there is no more room.`] : [] }
    }
    if (swap) {
      const index = p.segments.findIndex(({ id }) => id === ids[0]), other = index + (swap === 'next' ? 1 : -1)
      if (index < 0) throw Error('Only a shot on the main track can change places.')
      if (!p.segments[other]) throw Error(`There is no ${swap} shot.`)
      if (p.segments[index].locked || p.segments[other].locked) throw Error('Unlock both shots first.')
      assertEditable(p)
      const project = swapShots(p, Math.min(index, other))
      return { project, follow: {}, ids, time: project.segments[other].start }
    }
    if (track === 'up' || track === 'down') {
      const moving = byTime(p, ids), project = stepItems(p, ids, track === 'up' ? 1 : -1)
      keepWithShot(p, moving, project)
      const why = sharedKind(p, ids.map((id: string) => byId(p, id))) ? `There is no track further ${track}.` : 'These items are on different kinds of tracks, so they stay.'
      return { project, follow: { own: ids }, ids, notes: project === p ? [why] : spacingNote(p, moving, project) }
    }
    return moveTo(p, ids, to, track)
  },
}

const remove: Command = {
  name: 'delete',
  about: 'Deletes items.',
  details: ['While the main track magnet is on, the main track closes the gap. Linked items that start in a deleted shot are deleted too, unless they are locked. state shows which kinds are linked: text means titles and captions.'],
  examples: ['mattcut delete --project current --item a1b2c3d4 --item e5f6a7b8'],
  changes: true,
  parameters: [items],
  apply: (p, { item }) => ({ project: removeItems(p, item), follow: { own: item }, ids: item }),
}
export const itemCommands = [split, trim, move, remove]
