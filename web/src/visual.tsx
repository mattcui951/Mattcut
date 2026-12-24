import {
  ChevronLeft,
  ChevronRight,
  Diamond,
  FlipHorizontal2,
  FlipVertical2,
  RotateCcw,
  RotateCw,
  AlignHorizontalDistributeCenter,
  AlignVerticalDistributeCenter,
  AlignStartVertical,
  AlignEndVertical,
  AlignStartHorizontal,
  AlignEndHorizontal,
} from 'lucide-react'
import { useEffect, useLayoutEffect, useRef, useState, type KeyboardEvent, type PointerEvent } from 'react'
import { flushSync } from 'react-dom'
import { colorFilterIds, colorFilters, filterCategories, type ColorFilter } from './color'
import {
  blendModes,
  type BlendMode,
  type Clip,
  type Segment,
  type Visual,
  type VisualChannel,
  type VisualKeyframe,
} from './model'
import { paintFilterThumbnail } from './compositor'
import { resolveVisual, visualGeometry } from './render-composition'
import './visual.css'

export const pipDefaults: Visual = { x: 0.27, y: 0.26, scale: 0.34, fit: 'fit' }

type VisualPatch = Pick<Segment, 'visual' | 'visualKeyframes'>
type VisualProps = {
  segment: Pick<Segment, 'start' | 'end'> & VisualPatch
  time: number
  onChange: (patch: VisualPatch) => void
}

const tracks = [
  { name: 'Position', channels: ['x', 'y'] },
  { name: 'Scale', channels: ['scaleX', 'scaleY'] },
  { name: 'Rotation', channels: ['rotation'] },
  { name: 'Opacity', channels: ['opacity'] },
] as const
const keyTolerance = 0.0011
const limit = (value: number, min: number, max: number) => Math.min(max, Math.max(min, value))
const round = (value: number) => Math.round(value * 1000) / 1000
const percent = (value: number) => Math.round(value * 1000) / 10

function localTime(segment: VisualProps['segment'], time: number) {
  return limit(time - segment.start, 0, segment.end - segment.start)
}

function keyAt(keys: readonly VisualKeyframe[], time: number) {
  return keys.reduce<VisualKeyframe | undefined>((nearest, key) => {
    const distance = Math.abs(key.time - time)
    return distance <= keyTolerance && (!nearest || distance < Math.abs(nearest.time - time)) ? key : nearest
  }, undefined)
}

function snapshot(visual: Required<Visual>, channels: readonly VisualChannel[]): Partial<Visual> {
  const values: Partial<Visual> = {}
  for (const channel of channels) values[channel] = visual[channel]
  return values
}

function writeKey(keys: readonly VisualKeyframe[], time: number, values: Partial<Visual>): VisualKeyframe[] {
  const existing = keyAt(keys, time)
  if (existing) return keys.map((key) => (key === existing ? { ...key, ...values } : key))
  return [...keys, { time, ...values }].sort((a, b) => a.time - b.time)
}

function animatedPatch(
  segment: VisualProps['segment'],
  time: number,
  channels: readonly VisualChannel[],
  values: Partial<Visual>,
): VisualPatch {
  const keys = segment.visualKeyframes
  if (!keys?.some((key) => channels.some((channel) => key[channel] !== undefined)))
    return { visual: { ...segment.visual, ...values } }
  return {
    visualKeyframes: writeKey(keys, time, {
      ...snapshot(resolveVisual(segment.visual, keys, time), channels),
      ...values,
    }),
  }
}

function scaleBounds({ scaleX, scaleY }: Required<Visual>) {
  return { min: Math.max(0.1 / scaleX, 0.1 / scaleY), max: Math.min(4 / scaleX, 4 / scaleY) }
}

function proportionalScale(visual: Required<Visual>, factor: number) {
  const { min, max } = scaleBounds(visual)
  const ratio = limit(factor, min, max)
  return { scaleX: visual.scaleX * ratio, scaleY: visual.scaleY * ratio }
}

type NumberFieldProps = {
  label: string
  value: number
  min: number
  max: number
  step?: number
  unit?: string
  onChange: (value: number) => void
}

function NumberField({ label, value, min, max, step = 1, unit, onChange }: NumberFieldProps) {
  const [draft, setDraft] = useState<string | null>(null)
  return (
    <label className="visual-field">
      {label}
      <span className="visual-number">
        <input
          type="number"
          value={draft ?? value}
          min={min}
          max={max}
          step={step}
          aria-label={unit ? `${label} (${unit})` : label}
          onChange={(event) => {
            const { value, valueAsNumber } = event.currentTarget
            setDraft(value)
            if (valueAsNumber >= min && valueAsNumber <= max) onChange(valueAsNumber)
          }}
          onBlur={(event) => {
            const number = event.currentTarget.valueAsNumber
            if (Number.isFinite(number)) {
              const next = limit(number, min, max)
              if (next !== value) onChange(next)
            }
            setDraft(null)
          }}
          onKeyDown={(event) => {
            if (event.key === 'Enter') event.currentTarget.blur()
          }}
        />
        {unit && (
          <span className="visual-unit" aria-hidden="true">
            {unit}
          </span>
        )}
      </span>
    </label>
  )
}

function Adjustment({ label, value, min, max, step = 1, unit, onChange }: NumberFieldProps) {
  return (
    <label className="visual-adjustment">
      {label}
      <span aria-hidden="true">
        {value}
        {unit}
      </span>
      <input
        type="range"
        min={min}
        max={max}
        step={step}
        value={value}
        aria-label={label}
        aria-valuetext={`${value}${unit ?? ''}`}
        onChange={(event) => onChange(event.currentTarget.valueAsNumber)}
      />
    </label>
  )
}

function FilterBrowser({ thumb, visual, select, setStrength }: {
  thumb: string
  visual: Required<Visual>
  select: (filter: ColorFilter) => void
  setStrength: (strength: number) => void
}) {
  const [category, setCategory] = useState<(typeof filterCategories)[number] | 'All'>('All')
  const [query, setQuery] = useState('')
  const [poster, setPoster] = useState<{ src: string; image: HTMLImageElement }>()
  const grid = useRef<HTMLDivElement>(null)
  const { brightness, contrast, exposure, hue, saturation } = visual
  const search = query.trim().toLocaleLowerCase()
  const visible = colorFilterIds.filter((id) => {
    const look = colorFilters[id]
    return (
      (category === 'All' || look.category === category) &&
      `${look.name} ${look.category}`.toLocaleLowerCase().includes(search)
    )
  })

  useEffect(() => {
    if (!thumb) return
    const image = new Image()
    image.onload = () => setPoster({ src: thumb, image })
    image.src = thumb
    return () => { image.onload = null }
  }, [thumb])

  useLayoutEffect(() => {
    if (!poster || poster.src !== thumb || !grid.current) return
    for (const canvas of grid.current.querySelectorAll<HTMLCanvasElement>('canvas[data-color-filter]')) {
      const context = canvas.getContext('2d')
      if (context) paintFilterThumbnail(context, poster.image, {
        brightness, contrast, exposure, hue, saturation, filter: canvas.dataset.colorFilter as ColorFilter,
      })
    }
  }, [poster, thumb, category, search, brightness, contrast, exposure, hue, saturation])

  return (
    <div className="color-filters" role="group" aria-label="Color filters">
      <input
        type="search"
        aria-label="Search filters"
        placeholder="Search filters"
        value={query}
        onChange={(event) => setQuery(event.currentTarget.value)}
      />
      <div className="color-categories" role="group" aria-label="Filter categories">
        {(['All', ...filterCategories] as const).map((name) => (
          <button key={name} type="button" aria-pressed={category === name} onClick={() => setCategory(name)}>
            {name}
          </button>
        ))}
      </div>
      {visual.filter !== 'none' && <Adjustment
        label="Filter intensity"
        unit="%"
        value={percent(visual.filterStrength)}
        min={0}
        max={100}
        onChange={(next) => setStrength(next / 100)}
      />}
      <div className="color-filter-grid" ref={grid}>
        {visible.map((id) => (
          <button key={id} type="button" aria-pressed={visual.filter === id} onClick={() => select(id)}>
            {poster?.src === thumb && <canvas data-color-filter={id} width={144} height={90} aria-hidden="true" />}
            <span>{colorFilters[id].name}</span>
          </button>
        ))}
      </div>
      {visible.length === 0 && <p className="color-filter-empty" role="status">No matching filters</p>}
    </div>
  )
}

export function VisualEditor({
  segment,
  time,
  onSeek,
  onChange,
  defaults,
  clip,
  ratio,
  allowBlend = false,
}: VisualProps & {
  defaults?: Visual
  clip: Clip
  ratio: string
  onSeek: (time: number) => void
  allowBlend?: boolean
}) {
  const [colorOpen, setColorOpen] = useState(false)
  const timeInClip = localTime(segment, time)
  const keys = segment.visualKeyframes ?? []
  const visual = resolveVisual(segment.visual, keys, timeInClip)
  const [w, h] = ratio.split(':').map(Number)
  const box = visualGeometry(clip.width, clip.height, w, h, visual)
  const radians = (visual.rotation * Math.PI) / 180
  const cos = Math.abs(Math.cos(radians)),
    sin = Math.abs(Math.sin(radians))
  const edgeX = limit((1 - (box.width * cos + box.height * sin) / w) / 2, -1, 1)
  const edgeY = limit((1 - (box.width * sin + box.height * cos) / h) / 2, -1, 1)
  const change = <Key extends keyof Visual>(key: Key, next: Visual[Key]) => {
    const values = { [key]: next }
    const track = tracks.find(({ channels }) => channels.some((channel) => channel === key))
    onChange(
      track
        ? animatedPatch(segment, timeInClip, track.channels, values)
        : { visual: { ...segment.visual, ...values } },
    )
  }
  const { min: minScale, max: maxScale } = scaleBounds(visual)
  const inside = time >= segment.start && time <= segment.end
  const cropSides = [
    ['Left', 'cropLeft', 'cropRight'],
    ['Top', 'cropTop', 'cropBottom'],
    ['Right', 'cropRight', 'cropLeft'],
    ['Bottom', 'cropBottom', 'cropTop'],
  ] as const
  return (
    <div className="visual-editor">
      <div className="visual-heading">
        <strong>Transform</strong>
        <button
          type="button"
          className="visual-rotate"
          title="Rotate 90 degrees"
          aria-label="Rotate 90 degrees"
          onClick={() =>
            change('rotation', visual.rotation > 90 ? visual.rotation - 270 : visual.rotation + 90)
          }
        >
          <RotateCw size={15} />
        </button>
        <button
          type="button"
          onClick={() => onChange({ visual: { ...defaults }, visualKeyframes: [] })}
          title="Reset visual settings"
          aria-label="Reset visual settings"
        >
          <RotateCcw size={14} />
        </button>
      </div>
      <div className="visual-grid">
        <NumberField
          label="Position X"
          unit="%"
          value={percent(visual.x)}
          min={-100}
          max={100}
          step={0.1}
          onChange={(next) => change('x', next / 100)}
        />
        <NumberField
          label="Position Y"
          unit="%"
          value={percent(visual.y)}
          min={-100}
          max={100}
          step={0.1}
          onChange={(next) => change('y', next / 100)}
        />
        <NumberField
          label="Rotation"
          unit="°"
          value={round(visual.rotation)}
          min={-180}
          max={180}
          onChange={(next) => change('rotation', next)}
        />
        {visual.linkScale && (
          <NumberField
            label="Scale"
            unit="%"
            value={percent(visual.scaleX)}
            min={percent(visual.scaleX * minScale)}
            max={percent(visual.scaleX * maxScale)}
            step={0.1}
            onChange={(next) =>
              onChange(
                animatedPatch(
                  segment,
                  timeInClip,
                  tracks[1].channels,
                  proportionalScale(visual, next / 100 / visual.scaleX),
                ),
              )
            }
          />
        )}
      </div>
      {!visual.linkScale && (
        <div className="visual-grid">
          <NumberField
            label="Width"
            unit="%"
            value={percent(visual.scaleX)}
            min={10}
            max={400}
            step={0.1}
            onChange={(next) => change('scaleX', next / 100)}
          />
          <NumberField
            label="Height"
            unit="%"
            value={percent(visual.scaleY)}
            min={10}
            max={400}
            step={0.1}
            onChange={(next) => change('scaleY', next / 100)}
          />
        </div>
      )}
      <label className="visual-scale-lock">
        <input
          type="checkbox"
          checked={visual.linkScale}
          onChange={(event) => change('linkScale', event.currentTarget.checked)}
        />
        Uniform scale
      </label>
      <div className="alignTools" role="group" aria-label="Align to canvas">
        {(
          [
            ['Left', 'x', -edgeX, AlignStartVertical],
            ['Horizontal center', 'x', 0, AlignHorizontalDistributeCenter],
            ['Right', 'x', edgeX, AlignEndVertical],
            ['Top', 'y', -edgeY, AlignStartHorizontal],
            ['Vertical center', 'y', 0, AlignVerticalDistributeCenter],
            ['Bottom', 'y', edgeY, AlignEndHorizontal],
          ] as const
        ).map(([name, axis, position, Icon]) => (
          <button
            type="button"
            key={name}
            title={'Align ' + name.toLowerCase()}
            aria-label={'Align ' + name.toLowerCase()}
            onClick={() => change(axis, position)}
          >
            <Icon size={14} />
          </button>
        ))}
      </div>
      <Adjustment
        label="Opacity"
        unit="%"
        value={percent(visual.opacity)}
        min={0}
        max={100}
        onChange={(next) => change('opacity', next / 100)}
      />
      {allowBlend && (
        <label className="visual-field">
          Blend mode
          <select
            aria-label="Blend mode"
            value={visual.blendMode}
            onChange={(event) => change('blendMode', event.currentTarget.value as BlendMode)}
          >
            {blendModes.map((mode) => (
              <option key={mode} value={mode}>
                {mode[0].toUpperCase() + mode.slice(1).replace('-', ' ')}
              </option>
            ))}
          </select>
        </label>
      )}
      <details className="visual-section">
        <summary>
          <ChevronRight size={14} />
          Keyframes
        </summary>
        <div className="visual-keyframes">
          {tracks.map(({ name, channels }) => {
            const track = keys.filter((key) => channels.some((channel) => key[channel] !== undefined))
            const current = inside ? keyAt(track, timeInClip) : undefined
            const anchor = current ? current.time : time - segment.start
            const previous = track.findLast((key) => key.time < anchor)
            const next = track.find((key) => key.time > anchor)
            const jump = (key: VisualKeyframe) =>
              onSeek(Math.min(segment.start + key.time, segment.end - 0.001))
            const toggle = () => {
              const values = snapshot(visual, channels)
              if (!current) {
                onChange({ visualKeyframes: writeKey(keys, timeInClip, values) })
                return
              }
              const frame = { ...current }
              for (const channel of channels) delete frame[channel]
              const remaining = keys.flatMap((key) =>
                key === current ? (Object.keys(frame).length > 1 ? [frame] : []) : [key],
              )
              onChange({
                visualKeyframes: remaining,
                ...(track.length === 1 ? { visual: { ...segment.visual, ...values } } : {}),
              })
            }
            const action = (current ? 'Remove ' : 'Add ') + name.toLowerCase() + ' keyframe'
            const previousLabel = 'Previous ' + name.toLowerCase() + ' keyframe'
            const nextLabel = 'Next ' + name.toLowerCase() + ' keyframe'
            return (
              <div className="visual-keyframe" role="group" aria-label={name + ' keyframes'} key={name}>
                <span>{name}</span>
                <button
                  type="button"
                  disabled={!previous}
                  title={previousLabel}
                  aria-label={previousLabel}
                  onClick={() => previous && jump(previous)}
                >
                  <ChevronLeft size={14} />
                </button>
                <button
                  type="button"
                  disabled={!inside}
                  title={action}
                  aria-label={action}
                  aria-pressed={!!current}
                  onClick={toggle}
                >
                  <Diamond size={12} fill={current ? 'currentColor' : 'none'} />
                </button>
                <button
                  type="button"
                  disabled={!next}
                  title={nextLabel}
                  aria-label={nextLabel}
                  onClick={() => next && jump(next)}
                >
                  <ChevronRight size={14} />
                </button>
              </div>
            )
          })}
        </div>
      </details>
      <div className="visual-grid visual-mode">
        <label className="visual-field">
          Framing
          <select
            aria-label="Framing"
            value={visual.fit}
            onChange={(event) => change('fit', event.currentTarget.value as Visual['fit'])}
          >
            <option value="fill">Fill</option>
            <option value="fit">Fit</option>
          </select>
        </label>
        <div className="visual-mirror" role="group" aria-label="Flip">
          <button
            type="button"
            aria-pressed={visual.mirrorX}
            aria-label="Flip horizontally"
            title="Flip horizontally"
            onClick={() => change('mirrorX', !visual.mirrorX)}
          >
            <FlipHorizontal2 size={16} />
          </button>
          <button
            type="button"
            aria-pressed={visual.mirrorY}
            aria-label="Flip vertically"
            title="Flip vertically"
            onClick={() => change('mirrorY', !visual.mirrorY)}
          >
            <FlipVertical2 size={16} />
          </button>
        </div>
      </div>
      <details className="visual-section">
        <summary>
          <ChevronRight size={14} />
          Crop
        </summary>
        <div className="visual-grid">
          {cropSides.map(([label, side, opposite]) => (
            <NumberField
              key={side}
              label={label}
              unit="%"
              value={percent(visual[side])}
              min={0}
              max={90 - percent(visual[opposite])}
              onChange={(next) => change(side, next / 100)}
            />
          ))}
        </div>
      </details>
      <details className="visual-section" onToggle={(event) => setColorOpen(event.currentTarget.open)}>
        <summary>
          <ChevronRight size={14} />
          Color
        </summary>
        {colorOpen && <FilterBrowser
          thumb={clip.thumb}
          visual={visual}
          setStrength={(strength) => change('filterStrength', strength)}
          select={(filter) => {
            if (filter !== visual.filter) onChange({
              visual: {
                ...segment.visual,
                filter,
                filterStrength: visual.filter === 'none' || visual.filterStrength === 0 ? 1 : visual.filterStrength,
              },
            })
          }}
        />}
        <Adjustment
          label="Brightness"
          unit="%"
          value={percent(visual.brightness)}
          min={0}
          max={200}
          onChange={(next) => change('brightness', next / 100)}
        />
        <Adjustment
          label="Exposure"
          unit=" EV"
          value={visual.exposure}
          min={-2}
          max={2}
          step={0.1}
          onChange={(next) => change('exposure', next)}
        />
        <Adjustment
          label="Contrast"
          unit="%"
          value={percent(visual.contrast)}
          min={0}
          max={200}
          onChange={(next) => change('contrast', next / 100)}
        />
        <Adjustment
          label="Saturation"
          unit="%"
          value={percent(visual.saturation)}
          min={0}
          max={200}
          onChange={(next) => change('saturation', next / 100)}
        />
        <Adjustment
          label="Hue"
          unit="°"
          value={visual.hue}
          min={-180}
          max={180}
          onChange={(next) => change('hue', next)}
        />
      </details>
    </div>
  )
}

type Drag = {
  id: number
  mode: 'move' | 'resize'
  mouseX: number
  mouseY: number
  centerX: number
  centerY: number
  width: number
  height: number
  visual: Required<Visual>
  moved?: boolean
}

export function Placement({
  segment,
  time,
  clip,
  onChange,
}: VisualProps & { clip?: Pick<Clip, 'width' | 'height'> }) {
  const root = useRef<HTMLDivElement>(null)
  const drag = useRef<Drag | undefined>(undefined)
  const [size, setSize] = useState({ width: 0, height: 0 })
  const timeInClip = localTime(segment, time)
  const visual = resolveVisual(segment.visual, segment.visualKeyframes, timeInClip)
  const moveClip = (x: number, y: number) =>
    onChange(
      animatedPatch(segment, timeInClip, tracks[0].channels, {
        x: round(limit(x, -1, 1)),
        y: round(limit(y, -1, 1)),
      }),
    )
  const resizeClip = (scale: Pick<Visual, 'scaleX' | 'scaleY'>) =>
    onChange(animatedPatch(segment, timeInClip, tracks[1].channels, scale))
  const geometry =
    size.width && size.height
      ? visualGeometry(
          clip?.width || size.width,
          clip?.height || size.height,
          size.width,
          size.height,
          visual,
        )
      : undefined

  useLayoutEffect(() => {
    const node = root.current
    if (!node) return
    const measure = () => {
      const { width, height } = node.getBoundingClientRect()
      setSize((previous) =>
        previous.width === width && previous.height === height ? previous : { width, height },
      )
    }
    measure()
    // At once, so that the box is never a frame behind the picture.
    const observer = new ResizeObserver(() => flushSync(measure))
    observer.observe(node)
    return () => observer.disconnect()
  }, [])

  const start = (event: PointerEvent<HTMLButtonElement>, mode: Drag['mode']) => {
    if (!event.isPrimary || event.button !== 0 || !root.current) return
    const box = root.current.getBoundingClientRect()
    if (!box.width || !box.height) return
    drag.current = {
      id: event.pointerId,
      mode,
      mouseX: event.clientX,
      mouseY: event.clientY,
      centerX: box.left + (0.5 + visual.x) * box.width,
      centerY: box.top + (0.5 + visual.y) * box.height,
      width: box.width,
      height: box.height,
      visual,
    }
    event.stopPropagation()
    event.currentTarget.setPointerCapture(event.pointerId)
  }

  const move = (event: PointerEvent<HTMLButtonElement>) => {
    const state = drag.current
    if (!state || event.pointerId !== state.id) return
    const dx = event.clientX - state.mouseX
    const dy = event.clientY - state.mouseY
    // A second finger that comes down in time zooms instead.
    if (event.pointerType === 'touch' && !state.moved && Math.hypot(dx, dy) < 4) return
    state.moved = true
    const initial = state.visual
    if (state.mode === 'move') {
      moveClip(initial.x + dx / state.width, initial.y + dy / state.height)
      return
    }
    const vx = state.mouseX - state.centerX
    const vy = state.mouseY - state.centerY
    if (initial.linkScale) {
      resizeClip(proportionalScale(initial, 1 + (dx * vx + dy * vy) / Math.max(vx * vx + vy * vy, 1)))
      return
    }
    const angle = (initial.rotation * Math.PI) / 180
    const cos = Math.cos(angle)
    const sin = Math.sin(angle)
    resizeClip({
      scaleX: round(
        limit(initial.scaleX * (1 + (dx * cos + dy * sin) / Math.max(vx * cos + vy * sin, 1)), 0.1, 4),
      ),
      scaleY: round(
        limit(initial.scaleY * (1 + (dy * cos - dx * sin) / Math.max(vy * cos - vx * sin, 1)), 0.1, 4),
      ),
    })
  }

  const key = (event: KeyboardEvent<HTMLButtonElement>, mode: Drag['mode']) => {
    const dx = Number(event.key === 'ArrowRight') - Number(event.key === 'ArrowLeft')
    const dy = Number(event.key === 'ArrowDown') - Number(event.key === 'ArrowUp')
    if (!(dx || dy)) return
    event.preventDefault()
    event.stopPropagation()
    const step = event.shiftKey ? 0.05 : 0.01
    if (mode === 'move') {
      moveClip(visual.x + dx * step, visual.y + dy * step)
      return
    }
    resizeClip(
      visual.linkScale
        ? proportionalScale(visual, 1 + ((dx + dy) * step) / visual.scaleX)
        : {
            scaleX: round(limit(visual.scaleX + dx * step, 0.1, 4)),
            scaleY: round(limit(visual.scaleY + dy * step, 0.1, 4)),
          },
    )
  }

  const handlers = (mode: Drag['mode']) => ({
    onPointerDown: (event: PointerEvent<HTMLButtonElement>) => start(event, mode),
    onPointerMove: move,
    onLostPointerCapture: () => {
      drag.current = undefined
    },
    onKeyDown: (event: KeyboardEvent<HTMLButtonElement>) => key(event, mode),
  })

  const bounds = geometry && {
    left: `${(0.5 + visual.x) * 100}%`,
    top: `${(0.5 + visual.y) * 100}%`,
    width: geometry.width,
    height: geometry.height,
    transform: `translate(-50%, -50%) rotate(${visual.rotation}deg)`,
  }
  // Two boxes, because the guides lie between them.
  return (
    <div className="visual-placement" ref={root}>
      {bounds && (
        <>
          <div className="visual-bounds" style={bounds}>
            <button
              className="visual-placement-move"
              type="button"
              aria-label="Move clip with arrow keys"
              {...handlers('move')}
            />
          </div>
          <div className="visual-bounds visual-corner" style={bounds}>
            <button
              className="visual-placement-resize"
              type="button"
              aria-label="Resize clip with arrow keys"
              {...handlers('resize')}
            />
          </div>
        </>
      )}
    </div>
  )
}
