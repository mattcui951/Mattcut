import { useRef, useState, type PointerEvent, type RefObject } from 'react'
import { followAndScroll } from './gesture'
import { followMain, shortest } from './editing'
import { moveCut, moveItems, nearestCut, placeItems, sharedKind, snapPoints, snapTo, trimEdge, type Target } from './items'
import { clamp, type Project } from './project'
import { allItems, isShot, wholeGroups, type AnyItem } from './selection'
import { isLocked } from './tracks'
import type { TrackKind } from './model'

/** An edit that changes shots of the main track. Linked items follow, except the ones that were moved themselves. */
export type EditMain = (p: Project, time?: number, own?: string[], trimmed?: string) => boolean
type Options = {
  p: Project
  time: number
  snap: boolean
  chosen: string[]
  choose: (ids: string[]) => void
  pick: (item: AnyItem, time: number) => void
  edit: (p: Project, time?: number) => boolean
  editMain: EditMain
  report: (message: string) => void
  scroller: RefObject<HTMLDivElement | null>
  /** The element that holds all rows. Its width is the whole timeline. */
  sheet: RefObject<HTMLDivElement | null>
}
/** Lines drawn while dragging: times, and the height of a new track. */
export type Guides = { snap?: number; insert?: number; track?: number }

/** The row under the pointer, or the place between two rows where a new track fits. Null where the item cannot go. */
function targetAt(sheet: HTMLElement, y: number, kind: TrackKind, own: string): { target?: Target; top: number; line?: number } | null {
  const rows = [...sheet.querySelectorAll<HTMLElement>('[data-track]')].map((el) => ({
    id: el.dataset.track!, kind: el.dataset.kind as TrackKind, top: el.offsetTop, bottom: el.offsetTop + el.offsetHeight,
  }))
  const home = rows.find(({ id }) => id === own)!
  if (y > home.top - 2 && y < home.bottom + 2) return { top: home.top }
  const added = kind === 'main' ? 'overlay' : kind
  const none = !rows.some((row) => row.kind === added)
  for (let i = 0; i <= rows.length; i++) {
    const above = rows[i - 1], below = rows[i]
    if (y < (above ? above.bottom - 6 : -Infinity) || y > (below ? below.top + 6 : Infinity)) continue
    const after = added === 'audio' ? above?.kind === 'audio' && above : below && (below.kind === added || (none && below.kind === 'main')) && below
    if (after) return { target: { after: after.id }, top: y, line: added === 'audio' ? after.bottom + 2 : after.top - 2 }
  }
  const row = rows.find(({ top, bottom }) => y > top - 3 && y < bottom + 3)
  const layers: TrackKind[] = ['main', 'overlay']
  if (!row || (row.kind !== kind && !(layers.includes(row.kind) && layers.includes(kind)))) return null
  return { target: { track: row.id }, top: row.top }
}

/** Dragging items, their edges and the cuts between shots. */
export function useDragging(options: Options) {
  // A drag outlives the render it began in, so it reads the newest values.
  const latest = useRef(options)
  latest.current = options
  /** The project as it will be, while an edge or a cut is dragged. */
  const [preview, setPreview] = useState<Project | null>(null)
  const [guides, setGuides] = useState<Guides>({})
  const show = (next: Guides) =>
    setGuides((old) => (old.snap === next.snap && old.insert === next.insert && old.track === next.track ? old : next))
  const { p, time, snap, chosen, scroller, sheet } = options
  const length = p.duration || 16
  const point = (e: { clientX: number; clientY: number }) => {
    const { left, top, width } = sheet.current!.getBoundingClientRect()
    return { x: e.clientX - left, y: e.clientY - top, scale: length / width }
  }
  const attempt = (change: () => boolean) => {
    try {
      return change()
    } catch (error) {
      latest.current.report((error as Error).message)
      return false
    }
  }

  function dragItem(e: PointerEvent<HTMLElement>, item: AnyItem) {
    const ids = chosen.includes(item.id) ? chosen : wholeGroups(p, [item.id])
    if (ids !== chosen) options.choose([item.id])
    const fixed = isLocked(p, item)
    const from = point(e), points = snap ? snapPoints(p, ids, time) : []
    const moving = new Set(ids), items = allItems(p).filter(({ id }) => moving.has(id))
    const earliest = Math.min(...items.map(({ start }) => start))
    const kind = sharedKind(p, items)
    const own = item.track ?? 'main'
    let elements: HTMLElement[] = []
    const plan = (m: globalThis.PointerEvent) => {
      const { x, y, scale } = point(m)
      const goal = kind && targetAt(sheet.current!, y, kind, own)
      const placement = goal?.target && placeItems(p, ids, item.id, goal.target)
      const refused = !!kind && (!goal || (!!goal.target && !placement))
      const shots = p.magnet ? items.filter((other) => isShot(other) && (placement?.to.get(other.id) ?? other.track ?? 'main') === 'main') : []
      const limit = (dt: number) => clamp(dt, -earliest, Math.max(0, p.duration - item.start))
      let dt = limit((x - from.x) * scale), at: number | undefined
      if (!shots.includes(item)) {
        const best = snapTo(points, [item.start + dt, item.end + dt], 8 * scale)
        if (best && limit(dt + best.shift) === dt + best.shift) {
          dt += best.shift
          at = best.at
        }
      }
      const cut = shots.includes(item) ? x * scale : Math.min(...shots.map(({ start }) => start)) + dt
      return { dt, placement, cut, goal, refused, at, scale, inserts: shots.length > 0 }
    }
    followAndScroll(e, 4, scroller.current!, {
      move(m) {
        if (fixed) return
        const { dt, placement, cut, goal, refused, at, scale, inserts } = plan(m)
        if (!elements.length)
          elements = [...sheet.current!.querySelectorAll<HTMLElement>('[data-item]')].filter((el) => moving.has(el.dataset.item!))
        const home = sheet.current!.querySelector<HTMLElement>(`[data-track="${CSS.escape(own)}"]`)!
        const dy = !placement || !goal ? 0 : goal.line === undefined ? goal.top - home.offsetTop : point(m).y - from.y
        for (const el of elements) {
          el.dataset.dragged = ''
          el.style.transform = `translate(${dt / scale}px, ${dy}px)`
        }
        sheet.current!.classList.toggle('refused', refused)
        show({ snap: at, insert: inserts ? nearestCut(p.segments, cut).time : undefined, track: refused ? undefined : goal?.line })
      },
      end(moved, up) {
        // Measure before the items go back, or the browser has to lay everything out one more time.
        const result = moved && up && !fixed && plan(up)
        for (const el of elements) {
          delete el.dataset.dragged
          el.style.transform = ''
        }
        sheet.current?.classList.remove('refused')
        show({})
        if (!up) return
        if (!moved) latest.current.pick(item, point(up).x * point(up).scale)
        else if (result) {
          const { dt, placement, cut } = result
          attempt(() => latest.current.editMain(moveItems(latest.current.p, ids, { dt, placement, cut }), undefined, ids))
        }
      },
    })
  }

  /** Follows one time, such as an edge, and shows the result while it moves. */
  function dragTime(
    e: PointerEvent<HTMLElement>, start: number, points: number[], range: number,
    change: (p: Project, time: number) => Project, done: (time: number) => void, click?: (time: number) => void,
  ) {
    const from = point(e)
    const goal = (m: globalThis.PointerEvent) => {
      const { x, scale } = point(m), t = start + (x - from.x) * scale
      const best = snapTo(points, [t], range * scale)
      return { t: best?.at ?? t, at: best?.at }
    }
    followAndScroll(e, 2, scroller.current!, {
      move(m) {
        const { t, at } = goal(m)
        try {
          setPreview(change(latest.current.p, t))
        } catch {
          // The release reports why this cannot be done.
        }
        show({ snap: at })
      },
      end(moved, up) {
        setPreview(null)
        show({})
        if (!up) return
        if (moved) done(goal(up).t)
        else click?.(point(up).x * point(up).scale)
      },
    })
  }

  function dragEdge(e: PointerEvent<HTMLElement>, item: AnyItem, edge: 'start' | 'end') {
    if (!chosen.includes(item.id)) options.choose([item.id])
    const change = (now: Project, t: number) => {
      const own = allItems(now).find(({ id }) => id === item.id)
      return own ? trimEdge(now, own, edge, t) : now
    }
    const own = [item.id], trimmed = edge === 'start' ? item.id : undefined
    dragTime(e, item[edge], snap ? snapPoints(p, [item.id], time) : [], 8, (now, t) => followMain(now, change(now, t), own, trimmed).project,
      (t) => attempt(() => latest.current.editMain(change(latest.current.p, t), undefined, own, trimmed)), (t) => latest.current.pick(item, t))
  }

  function dragCut(e: PointerEvent<HTMLElement>, index: number) {
    const [left, right] = p.segments.slice(index, index + 2)
    dragTime(e, right.start, snap ? snapPoints(p, [left.id, right.id], time) : [], 12, (now, t) => moveCut(now, index, t), (t) => {
      const at = clamp(t, left.start + shortest, right.end - shortest)
      if (attempt(() => latest.current.edit(moveCut(latest.current.p, index, t), at))) latest.current.choose([right.id])
    })
  }
  return { preview, guides, dragItem, dragEdge, dragCut }
}
