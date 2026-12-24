import type { TrackItem } from './model'

export const titleFonts = ['Sans', 'Serif', 'Mono'] as const
export const titlePositions = ['top', 'middle', 'bottom'] as const
export const titleAlignments = ['left', 'center', 'right'] as const
export type CaptionView = 'original' | 'translated' | 'both'

export type TextCue = TrackItem & {
  id: string
  start: number
  end: number
  text: string
  kind: 'title' | 'caption'
  speaker?: string
  hideSpeaker?: boolean
  language?: string
  translation?: { text: string; language: string; source: string; view: CaptionView }
  font?: (typeof titleFonts)[number]
  size?: number
  color?: string
  backplate?: boolean
  effect?: 'plain' | 'outline' | 'shadow' | 'glow'
  outlineEnabled?: boolean
  outlineColor?: string
  outlineWidth?: number
  shadowEnabled?: boolean
  shadowColor?: string
  shadowOpacity?: number
  shadowBlur?: number
  shadowDistance?: number
  shadowAngle?: number
  letterSpacing?: number
  lineSpacing?: number
  opacity?: number
  rotation?: number
  shiftX?: number
  shiftY?: number
  position?: (typeof titlePositions)[number]
  align?: (typeof titleAlignments)[number]
}

// One cue owns both lines, so trimming, splitting and exporting never drift.
export function captionText(cue: TextCue, view = cue.translation?.view) {
  if (cue.kind !== 'caption' || !cue.text.trim()) return cue.text
  const translation = cue.translation?.text.trim()
  let line = cue.text
  if (translation && view === 'translated') line = translation
  if (translation && view === 'both') line += '\n' + translation
  const name = cue.speaker?.trim()
  return name && !cue.hideSpeaker ? name + ': ' + line : line
}

const fontStacks = {
  Sans: 'system-ui, sans-serif',
  Serif: 'Georgia, serif',
  Mono: 'Consolas, monospace',
}

export function titleStyle(cue: TextCue) {
  const caption = cue.kind === 'caption'
  return {
    font: cue.font ?? 'Sans',
    size: cue.size ?? (caption ? 5 : 8),
    color: cue.color ?? '#ffffff',
    backplate: cue.backplate ?? caption,
    effect: cue.effect ?? 'plain',
    outlineEnabled: cue.outlineEnabled ?? (cue.effect === 'outline'),
    outlineColor: cue.outlineColor ?? '#09090c',
    outlineWidth: cue.outlineWidth ?? 12.5,
    shadowEnabled: cue.shadowEnabled ?? (cue.effect === 'shadow'),
    shadowColor: cue.shadowColor ?? '#000000',
    shadowOpacity: cue.shadowOpacity ?? 100,
    shadowBlur: cue.shadowBlur ?? 13,
    shadowDistance: cue.shadowDistance ?? 9,
    shadowAngle: cue.shadowAngle ?? 90,
    letterSpacing: cue.letterSpacing ?? 0,
    lineSpacing: cue.lineSpacing ?? 0,
    opacity: cue.opacity ?? 100,
    rotation: cue.rotation ?? 0,
    shiftX: cue.shiftX ?? 0,
    shiftY: cue.shiftY ?? 0,
    position: cue.position ?? (caption ? 'bottom' : 'middle'),
    align: cue.align ?? 'center',
  } as const
}

const srtTiming =
  /^(\d{2,}):(\d{2}):(\d{2})[,.](\d{3})\s*-->\s*(\d{2,}):(\d{2}):(\d{2})[,.](\d{3})(?:\s+.*)?$/

function srtSeconds([hours, minutes, seconds, millis]: string[]) {
  if (Number(minutes) >= 60 || Number(seconds) >= 60) return NaN
  return Number(hours) * 3600 + Number(minutes) * 60 + Number(seconds) + Number(millis) / 1000
}

export function parseSrt(source: string): TextCue[] {
  const cues: TextCue[] = []
  const normalized = source
    .replace(/^\uFEFF/, '')
    .replace(/\r\n?/g, '\n')
    .trim()
  for (const block of normalized.split(/\n[^\S\n]*\n+/)) {
    const lines = block.split('\n')
    const timingIndex = /^\s*\d+\s*$/.test(lines[0]) ? 1 : 0
    const timing = lines[timingIndex]?.trim().match(srtTiming)
    if (!timing) continue
    const start = srtSeconds(timing.slice(1, 5))
    const end = srtSeconds(timing.slice(5, 9))
    const text = lines
      .slice(timingIndex + 1)
      .join('\n')
      .replace(/<br\s*\/?>/gi, '\n')
      .replace(/<\/?(?:b|i|u|font)(?:\s+[^>]*)?>/gi, '')
      .trim()
    if (text && Number.isFinite(start) && Number.isFinite(end) && end > start) {
      cues.push({ id: crypto.randomUUID(), kind: 'caption', start, end, text })
    }
  }
  if (!cues.length) throw new Error('This SRT file has no valid captions.')
  return cues.sort((a, b) => a.start - b.start)
}

export async function readSrt(file: Blob): Promise<TextCue[]> {
  const data = new Uint8Array(await file.arrayBuffer())
  const encoding =
    data[0] === 0xff && data[1] === 0xfe
      ? 'utf-16le'
      : data[0] === 0xfe && data[1] === 0xff
        ? 'utf-16be'
        : 'utf-8'
  return parseSrt(new TextDecoder(encoding).decode(data))
}

function srtTimestamp(milliseconds: number) {
  const wholeSeconds = Math.floor(milliseconds / 1000)
  const clock = [Math.floor(wholeSeconds / 3600), Math.floor(wholeSeconds / 60) % 60, wholeSeconds % 60]
  return `${clock.map((part) => String(part).padStart(2, '0')).join(':')},${String(milliseconds % 1000).padStart(3, '0')}`
}

export function formatSrt(cues: TextCue[]) {
  const captions = cues
    .filter((cue) => cue.kind === 'caption' && cue.text.trim())
    .sort((a, b) => a.start - b.start)
  return captions
    .map((cue, index) => {
      const start = Math.round(cue.start * 1000)
      const end = Math.max(start + 1, Math.round(cue.end * 1000))
      const text = captionText(cue)
        .trim()
        .replace(/\r\n?/g, '\n')
        .replace(/\n(?:[^\S\n]*\n)+/g, '\n')
      return `${index + 1}\r\n${srtTimestamp(start)} --> ${srtTimestamp(end)}\r\n${text.replaceAll('\n', '\r\n')}\r\n`
    })
    .join('\r\n')
}

const graphemes =
  typeof Intl.Segmenter === 'function' ? new Intl.Segmenter(undefined, { granularity: 'grapheme' }) : null

type Context2D = CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D

function wrapText(ctx: Context2D, text: string, maxWidth: number) {
  return text.split(/\r\n?|\n/).flatMap((paragraph) => {
    const lines: string[] = []
    let line = ''
    for (const word of paragraph.trim().split(/\s+/u)) {
      const combined = line ? `${line} ${word}` : word
      if (ctx.measureText(combined).width <= maxWidth) {
        line = combined
        continue
      }
      if (line) lines.push(line)
      line = ''
      if (ctx.measureText(word).width <= maxWidth) {
        line = word
        continue
      }
      const clusters = graphemes
        ? Array.from(graphemes.segment(word), (part) => part.segment)
        : Array.from(word)
      for (const segment of clusters) {
        if (line && ctx.measureText(line + segment).width > maxWidth) {
          lines.push(line)
          line = ''
        }
        line += segment
      }
    }
    return [...lines, line]
  })
}

function textDirection(text: string) {
  const initial = text.match(/\p{Letter}/u)?.[0] ?? ''
  return /^[\p{Script=Arabic}\p{Script=Hebrew}\p{Script=Syriac}\p{Script=Thaana}\p{Script=Nko}\p{Script=Adlam}]$/u.test(
    initial,
  )
    ? 'rtl'
    : 'ltr'
}

export const visibleTitles = (texts: TextCue[], time: number) =>
  texts.filter((cue) => cue.start <= time && time < cue.end && cue.text.trim())

export function drawTitles(ctx: Context2D, texts: TextCue[], time: number) {
  const visible = visibleTitles(texts, time)
  if (!visible.length) return
  const { width, height } = ctx.canvas
  const shortEdge = Math.min(width, height)
  const inset = shortEdge * 0.075
  const offsets = new Map<string, number>()

  ctx.save()
  try {
    ctx.textBaseline = 'middle'
    for (const cue of visible) {
      const style = titleStyle(cue)
      const size = (shortEdge * Math.max(1, Math.min(18, style.size))) / 100
      const pad = size * 0.26
      const maxWidth = width - inset * 2 - pad * 2
      ctx.font = `${cue.kind === 'caption' ? 600 : 700} ${size}px ${fontStacks[style.font]}`
      if ('letterSpacing' in ctx) ctx.letterSpacing = `${size * style.letterSpacing / 100}px`
      ctx.textAlign = style.align
      const x =
        style.align === 'left' ? inset + pad : style.align === 'right' ? width - inset - pad : width / 2
      const lines = wrapText(ctx, captionText(cue), maxWidth)
      const lineHeight = size * 1.32
      const baselineStep = lineHeight + size * style.lineSpacing / 100
      const blockHeight = (lines.length - 1) * baselineStep + lineHeight
      const slot = `${style.position}/${style.align}`
      const offset = offsets.get(slot) ?? 0
      const y =
        style.position === 'top'
          ? inset + offset
          : style.position === 'bottom'
            ? height - inset - offset - blockHeight
            : (height - blockHeight) / 2 + offset
      offsets.set(slot, offset + blockHeight + pad)
      ctx.save()
      ctx.globalAlpha = Math.max(0, Math.min(100, style.opacity)) / 100
      if (style.rotation || style.shiftX || style.shiftY) {
        ctx.translate(x + (width * style.shiftX) / 100, y + blockHeight / 2 + (height * style.shiftY) / 100)
        ctx.rotate((style.rotation * Math.PI) / 180)
        ctx.translate(-x, -y - blockHeight / 2)
      }
      for (const [row, line] of lines.entries()) {
        if (!line) continue
        ctx.direction = textDirection(line)
        const lineWidth = Math.min(maxWidth, ctx.measureText(line).width)
        const rowTop = y + row * baselineStep
        const baseline = rowTop + lineHeight / 2
        if (style.backplate) {
          const left =
            style.align === 'left' ? x : style.align === 'right' ? x - lineWidth : x - lineWidth / 2
          ctx.fillStyle = 'rgba(0, 0, 0, 0.76)'
          ctx.fillRect(left - pad, rowTop, lineWidth + pad * 2, lineHeight)
        }
        ctx.save()
        const outline = style.outlineEnabled && style.outlineWidth > 0
        if (style.shadowEnabled) {
          const alpha = Math.round(style.shadowOpacity * 255 / 100).toString(16).padStart(2, '0')
          const angle = style.shadowAngle * Math.PI / 180
          const distance = size * style.shadowDistance / 100
          ctx.shadowColor = style.shadowColor + alpha
          ctx.shadowBlur = size * style.shadowBlur / 100
          ctx.shadowOffsetX = Math.cos(angle) * distance
          ctx.shadowOffsetY = Math.sin(angle) * distance
        }
        if (outline) {
          ctx.strokeStyle = style.outlineColor
          ctx.lineJoin = 'round'
          ctx.lineWidth = size * style.outlineWidth / 100
          ctx.strokeText(line, x, baseline, maxWidth)
          ctx.shadowColor = 'transparent'
        }
        if (style.effect === 'glow' && (!style.shadowEnabled || outline)) {
          ctx.shadowColor = style.color
          ctx.shadowBlur = size * 0.32
          ctx.shadowOffsetX = 0
          ctx.shadowOffsetY = 0
        }
        ctx.fillStyle = style.color
        ctx.fillText(line, x, baseline, maxWidth)
        ctx.restore()
      }
      ctx.restore()
    }
  } finally {
    ctx.restore()
  }
}
