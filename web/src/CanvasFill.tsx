import { useLayoutEffect, useRef, useState } from 'react'
import { canvasImageLimit, canvasPatterns, type CanvasFillSettings, type CanvasPatternName } from './model'
import type { Project } from './project'
import './canvas-fill.css'

const patternNames: Record<CanvasPatternName, string> = {
  checker: 'Checkerboard',
  stripes: 'Diagonal stripes',
  dots: 'Dots',
}

async function embedImage(source: File | string) {
  const local = typeof source !== 'string'
  const url = local ? URL.createObjectURL(source) : source
  try {
    const image = new Image()
    image.src = url
    await image.decode()
    const canvas = document.createElement('canvas')
    const context = canvas.getContext('2d')!
    const mime = local && source.type === 'image/jpeg' ? 'image/jpeg' : 'image/png'
    for (const size of [1280, 960, 720]) {
      const scale = Math.min(1, size / Math.max(image.naturalWidth, image.naturalHeight))
      canvas.width = Math.max(1, Math.round(image.naturalWidth * scale))
      canvas.height = Math.max(1, Math.round(image.naturalHeight * scale))
      context.imageSmoothingQuality = 'high'
      context.drawImage(image, 0, 0, canvas.width, canvas.height)
      const src = canvas.toDataURL(mime, 0.88)
      if (src.length <= canvasImageLimit && src !== 'data:,') return src
    }
    throw new Error('Image exceeds the canvas fill size limit.')
  } finally {
    if (local) URL.revokeObjectURL(url)
  }
}

export function CanvasFill({ p, edit }: { p: Project; edit: (next: Project) => boolean }) {
  const fill = p.canvasFill
  const mode = fill?.mode ?? 'solid'
  const images = p.clips.filter((clip) => clip.kind === 'image' && !clip.offline)
  const fileInput = useRef<HTMLInputElement>(null)
  const latest = useRef({ p, edit })
  const operation = useRef(0)
  const [pending, setPending] = useState(false)
  const [error, setError] = useState('')

  useLayoutEffect(() => {
    latest.current = { p, edit }
  })
  useLayoutEffect(() => {
    return () => { operation.current++ }
  }, [])

  function setFill(canvasFill: CanvasFillSettings | undefined) {
    operation.current++
    setPending(false)
    setError('')
    edit({ ...p, canvasFill })
  }

  async function chooseImage(name: string, source: File | string) {
    const ticket = ++operation.current
    setError('')
    setPending(true)
    try {
      const src = await embedImage(source)
      const { p: current, edit: apply } = latest.current
      if (
        ticket === operation.current &&
        current.id === p.id &&
        current.canvasFill === fill &&
        current.activeSequence?.id === p.activeSequence?.id
      ) {
        apply({ ...current, canvasFill: { mode: 'image', src, name: name.slice(0, 255) } })
      }
    } catch {
      if (ticket === operation.current) setError('Could not read this image. Try a PNG or JPEG.')
    } finally {
      if (ticket === operation.current) setPending(false)
    }
  }

  return (
    <fieldset className="canvas-fill">
      <legend>Canvas background</legend>
      <label>
        Fill
        <select
          aria-label="Canvas background fill"
          value={mode}
          onChange={({ currentTarget: { value } }) => {
            if (value === 'blur') setFill({ mode: 'blur', strength: 45 })
            else if (value === 'image') setFill({ mode: 'image' })
            else if (value === 'pattern') setFill({ mode: 'pattern', pattern: 'checker' })
            else setFill(undefined)
          }}
        >
          <option value="solid">Solid color</option>
          <option value="blur">Blur from main clip</option>
          <option value="image">Image</option>
          <option value="pattern">Pattern</option>
        </select>
      </label>
      {mode === 'solid' && (
        <label className="canvasColor">
          Canvas color
          <input
            type="color"
            value={p.background ?? '#111111'}
            onChange={(event) => edit({ ...p, background: event.currentTarget.value })}
          />
        </label>
      )}
      {fill?.mode === 'blur' && (
        <label>
          Blur strength <span aria-hidden="true">{fill.strength}%</span>
          <input
            aria-label="Blur strength"
            aria-valuetext={`${fill.strength}%`}
            type="range"
            min={1}
            max={100}
            value={fill.strength}
            onChange={(event) => setFill({ ...fill, strength: event.currentTarget.valueAsNumber })}
          />
        </label>
      )}
      {fill?.mode === 'image' && (
        <>
          {images.length > 0 && (
            <label>
              Media bin image
              <select
                aria-label="Media bin image"
                value=""
                onChange={(event) => {
                  const clip = images.find((image) => image.id === event.currentTarget.value)
                  if (clip) void chooseImage(clip.name, clip.file ?? clip.url)
                }}
              >
                <option value="" disabled>Choose an image</option>
                {images.map((image) => (
                  <option key={image.id} value={image.id}>{image.name}</option>
                ))}
              </select>
            </label>
          )}
          <input
            ref={fileInput}
            type="file"
            hidden
            accept="image/png,image/jpeg,image/webp,image/avif,image/gif,image/bmp"
            onChange={(event) => {
              const file = event.currentTarget.files?.[0]
              event.currentTarget.value = ''
              if (file) void chooseImage(file.name, file)
            }}
          />
          <button type="button" className="soft wide" onClick={() => fileInput.current?.click()}>
            Choose image file
          </button>
          <p className="canvas-fill-status" role="status">
            {pending ? 'Reading image…' : (fill.name ?? 'Choose an image for the background.')}
          </p>
          {error && <p className="canvas-fill-error" role="alert">{error}</p>}
        </>
      )}
      {fill?.mode === 'pattern' && (
        <label>
          Pattern
          <select
            aria-label="Pattern"
            value={fill.pattern}
            onChange={(event) => setFill({ ...fill, pattern: event.currentTarget.value as CanvasPatternName })}
          >
            {canvasPatterns.map((pattern) => (
              <option key={pattern} value={pattern}>{patternNames[pattern]}</option>
            ))}
          </select>
        </label>
      )}
    </fieldset>
  )
}
