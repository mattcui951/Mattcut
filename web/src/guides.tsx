import { useEffect, useId, useLayoutEffect, useRef, useState, type CSSProperties, type KeyboardEvent, type PointerEvent, type RefObject } from 'react'
import { createPortal, flushSync } from 'react-dom'
import { Ruler } from 'lucide-react'
import { useStoredChoice } from './choice'
import { followPointer } from './gesture'
import { exportDimensions, type Guide } from './model'
import { besideAnchor } from './popover'
import { clamp, uid, type Project } from './project'
import { rulerStep } from './ruler'
import './guides.css'

export const guideLimit = 50
type OnOff = 'on' | 'off'
const onOff = { on: '', off: '' }

/** Where the picture lies in its area, and how large one pixel of the canvas is on the screen. */
function useFrame(area: RefObject<HTMLElement | null>, width: number) {
  const [frame, set] = useState({ x: 0, y: 0, scale: 0, across: 0, down: 0 })
  useLayoutEffect(() => {
    const el = area.current!, picture = el.querySelector('.frame')!
    const measure = () => {
      const outer = el.getBoundingClientRect(), box = picture.getBoundingClientRect()
      set({ x: box.left - outer.left, y: box.top - outer.top, scale: box.width / width, across: outer.width, down: outer.height })
    }
    measure()
    const observer = new ResizeObserver(() => flushSync(measure))
    observer.observe(el)
    observer.observe(picture)
    el.addEventListener('scroll', measure)
    return () => {
      observer.disconnect()
      el.removeEventListener('scroll', measure)
    }
  }, [width])
  return frame
}

function Rulers({ area, width, pull }: { area: RefObject<HTMLElement | null>; width: number; pull: (e: PointerEvent<HTMLElement>, axis: Guide['axis']) => void }) {
  const { x, y, scale, across, down } = useFrame(area, width)
  const labels = (from: number, length: number) => {
    if (!scale) return []
    const step = rulerStep(scale), first = Math.ceil(-from / scale / step)
    return Array.from({ length: Math.max(0, Math.floor((length - from) / scale / step) - first + 1) }, (_, i) => {
      const value = Math.round((first + i) * step)
      return { value, at: from + value * scale }
    })
  }
  return (
    <>
      <div className="canvas-ruler top-ruler" title="Drag to add a horizontal guide" onPointerDown={(e) => pull(e, 'y')}>
        {labels(x, across).map(({ value, at }) => (
          <span key={value} style={{ left: at }}>
            {value}
          </span>
        ))}
      </div>
      <div className="canvas-ruler left-ruler" title="Drag to add a vertical guide" onPointerDown={(e) => pull(e, 'x')}>
        {labels(y, down).map(({ value, at }) => (
          <span key={value} style={{ top: at }}>
            {value}
          </span>
        ))}
      </div>
    </>
  )
}

type Props = {
  p: Project
  edit: (next: Project) => boolean
  area: RefObject<HTMLElement | null>
  /** Without footage there is no frame to put a guide on. */
  visible: boolean
  playing: boolean
  full: boolean
  /** Key presses until the next release are one undo step. */
  startKeys: () => void
}

/** The rulers beside the preview, the guides on it and their menu. Guides help with placing and are never drawn into the picture. */
export function useGuides({ p, edit, area, visible, playing, full, startKeys }: Props) {
  const [rulers, setRulers] = useStoredChoice<OnOff>('mattcut-rulers', onOff, 'off')
  const [shown, show] = useStoredChoice<OnOff>('mattcut-guides', onOff, 'on')
  const [locked, lock] = useStoredChoice<OnOff>('mattcut-guides-locked', onOff, 'off')
  const [drag, setDrag] = useState<Guide>()
  const [position, setPosition] = useState<CSSProperties>()
  const id = useId(), menu = useRef<HTMLDivElement>(null), button = useRef<HTMLButtonElement>(null)
  const wanted = useRef('')
  const guides = p.guides ?? []
  const size = exportDimensions(p.ratio, p.resolution ?? 720)
  const pixels = (axis: Guide['axis']) => (axis === 'x' ? size.width : size.height)
  const change = (next: Guide[]) => edit({ ...p, guides: next.length ? next : undefined })
  const full50 = guides.length >= guideLimit

  useEffect(() => {
    if (wanted.current) document.querySelector<HTMLElement>(`[data-guide="${wanted.current}"]`)?.focus()
    wanted.current = ''
  }, [p.guides])

  function add(axis: Guide['axis'], at = 0.5) {
    const guide = { id: uid(), axis, at }
    show('on')
    wanted.current = guide.id
    change([...guides, guide])
  }
  /** Follows the pointer in whole pixels of the canvas. Dropped outside of the frame, the guide goes away. */
  function move(e: PointerEvent<HTMLElement>, axis: Guide['axis'], guide?: Guide) {
    if (e.button !== 0 || !e.isPrimary) return
    const place = ({ clientX, clientY }: { clientX: number; clientY: number }) => {
      const box = area.current!.querySelector('.frame')!.getBoundingClientRect()
      const at = axis === 'x' ? (clientX - box.left) / box.width : (clientY - box.top) / box.height
      return at >= 0 && at <= 1 ? Math.round(at * pixels(axis)) / pixels(axis) : at
    }
    followPointer(e, 2, {
      move: (now) => setDrag({ id: guide?.id ?? '', axis, at: place(now) }),
      end(moved, now) {
        setDrag(undefined)
        if (!moved || !now) return
        const at = place(now), inside = at >= 0 && at <= 1
        if (!guide) return inside && add(axis, at)
        if (at !== guide.at) change(guides.flatMap((one) => (one.id !== guide.id ? one : inside ? { ...one, at } : [])))
      },
    })
  }
  function key(e: KeyboardEvent, guide: Guide) {
    const remove = e.key === 'Delete' || e.key === 'Backspace'
    if ((!remove && !e.key.startsWith('Arrow')) || e.ctrlKey || e.metaKey || e.altKey) return
    e.preventDefault()
    e.stopPropagation()
    if (locked === 'on') return
    if (remove) {
      button.current?.focus()
      change(guides.filter((one) => one !== guide))
      return
    }
    const [less, more] = guide.axis === 'x' ? ['ArrowLeft', 'ArrowRight'] : ['ArrowUp', 'ArrowDown']
    const direction = Number(e.key === more) - Number(e.key === less)
    const at = clamp((Math.round(guide.at * pixels(guide.axis)) + direction * (e.shiftKey ? 10 : 1)) / pixels(guide.axis), 0, 1)
    if (!direction || at === guide.at) return
    if (!e.repeat) startKeys()
    change(guides.map((one) => (one === guide ? { ...one, at } : one)))
  }

  const lines = shown === 'on' && !playing && !full && (
    <div className="guides" data-locked={locked}>
      {[...guides.map((one) => (one.id === drag?.id ? drag : one)), ...(drag && !drag.id ? [drag] : [])].map((guide) => {
        const at = Math.round(guide.at * pixels(guide.axis))
        return (
          <div
            key={guide.id}
            data-guide={guide.id}
            className={'canvas-guide canvas-guide-' + guide.axis}
            style={{ [guide.axis === 'x' ? 'left' : 'top']: guide.at * 100 + '%' }}
            role="slider"
            tabIndex={0}
            aria-label={guide.axis === 'x' ? 'Vertical guide' : 'Horizontal guide'}
            aria-orientation={guide.axis === 'x' ? 'horizontal' : 'vertical'}
            aria-valuemin={0}
            aria-valuemax={pixels(guide.axis)}
            aria-valuenow={at}
            aria-valuetext={at + ' pixels'}
            aria-disabled={locked === 'on'}
            onPointerDown={(e) => locked === 'off' && move(e, guide.axis, guide)}
            onKeyDown={(e) => key(e, guide)}
          >
            {guide === drag && <output>{at} px</output>}
          </div>
        )
      })}
    </div>
  )
  const beside = rulers === 'on' && visible && !full && <Rulers area={area} width={size.width} pull={(e, axis) => !full50 && move(e, axis)} />
  const box = (label: string, value: OnOff, set: (value: OnOff) => void) => (
    <label>
      <input type="checkbox" checked={value === 'on'} onChange={(e) => set(e.target.checked ? 'on' : 'off')} />
      {label}
    </label>
  )
  const addButton = (label: string, axis: Guide['axis']) => (
    <button
      type="button"
      className="soft"
      disabled={!visible || full50}
      title={full50 ? `A timeline can have ${guideLimit} guides.` : undefined}
      onClick={() => {
        menu.current?.hidePopover()
        add(axis)
      }}
    >
      {label}
    </button>
  )
  const control = (
    <>
      <button
        ref={button}
        type="button"
        popoverTarget={id}
        aria-haspopup="dialog"
        title="Rulers and guides"
        className={rulers === 'on' ? 'lit' : ''}
        onClick={(e) => setPosition(besideAnchor(e.currentTarget.getBoundingClientRect()))}
      >
        <Ruler />
      </button>
      {createPortal(
        <div ref={menu} id={id} popover="auto" className="marker-menu link-menu guide-menu" role="dialog" aria-labelledby={id + '-title'} style={position}>
          <b id={id + '-title'}>Rulers and guides</b>
          {box('Show rulers', rulers, setRulers)}
          {box('Show guides', shown, show)}
          {addButton('Add vertical guide', 'x')}
          {addButton('Add horizontal guide', 'y')}
          {box('Lock guides', locked, lock)}
          <button type="button" className="soft" disabled={!guides.length} onClick={() => change([])}>
            Clear guides
          </button>
        </div>,
        document.body,
      )}
    </>
  )
  return { lines, rulers: beside, control }
}
