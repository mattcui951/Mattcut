import { captionText, parseSrt, type TextCue } from './titles'

const stamp = '(?:\\d+:)?\\d+:\\d{2}(?:[.,]\\d{1,3})?'
const txtRange = new RegExp('^\\s*(' + stamp + ')\\s*(?:-->|-)\\s*(' + stamp + ')(?:\\s+(.*)|\\s*)$')
const txtStart = new RegExp('^\\s*(?:\\[(' + stamp + ')\\]\\s*|(' + stamp + ')(?:[ \\t]+|$))([^\\n]*)$')
const vttStamp = '(?:\\d{2,}:)?\\d{2}:\\d{2}\\.\\d{3}'
const vttRange = new RegExp('^(' + vttStamp + ')\\s+-->\\s+(' + vttStamp + ')(?:\\s+.*)?$')
const lrcStamp = /^\[(\d+:\d{2}(?:[.,]\d{1,3})?)\]/
const endHold = 3

type Line = { start: number; text: string; end?: number }
type Format = 'srt' | 'ass' | 'lrc' | 'txt' | 'vtt'

function time(value: string) {
  if (!/^(?:\d+:\d{1,2}:|\d+:)\d{2}(?:[.,]\d{1,3})?$/.test(value)) return NaN
  const parts = value.replace(',', '.').split(':').map(Number)
  const seconds = parts.pop()!
  const minutes = parts.pop()!
  const hours = parts[0] ?? 0
  if (seconds >= 60 || (parts.length && minutes >= 60)) return NaN
  return Math.round((hours * 3600 + minutes * 60 + seconds) * 1000) / 1000
}

function cueList(lines: Line[]) {
  const ordered = lines.filter(({ start }) => Number.isFinite(start)).sort((a, b) => a.start - b.start)
  const cues: TextCue[] = []
  let next = 0
  for (const { start, text, end } of ordered) {
    if (!text.trim()) continue
    while (next < ordered.length && ordered[next].start <= start) next++
    const stop = end ?? ordered[next]?.start ?? start + endHold
    const from = Math.max(0, start)
    if (!Number.isFinite(stop) || stop <= from) continue
    cues.push({ id: crypto.randomUUID(), kind: 'caption', start: from, end: stop, text: text.trim() })
  }
  return cues
}

function assText(value: string) {
  let drawing = false
  const parts = value.split(/(\{[^}]*\})/)
  return parts
    .map((part, index) => {
      if (index % 2 === 0) return drawing ? '' : part
      for (const tag of part.matchAll(/\\p(\d+)/gi)) drawing = Number(tag[1]) > 0
      return ''
    })
    .join('')
    .replace(/\\[nN]/g, '\n')
    .replace(/\\h/g, '\u00A0')
}

function assLines(source: string): Line[] {
  const lines: Line[] = []
  let events = false
  let fields = ['layer', 'start', 'end', 'style', 'name', 'marginl', 'marginr', 'marginv', 'effect', 'text']
  for (const row of source.split('\n')) {
    const line = row.trim()
    if (line.startsWith('[')) {
      events = /^\[events\]$/i.test(line)
      continue
    }
    if (!events) continue
    const format = /^format\s*:\s*(.*)$/i.exec(line)
    if (format) {
      fields = format[1]
        .toLowerCase()
        .split(',')
        .map((field) => field.trim())
      continue
    }
    const dialogue = /^dialogue\s*:\s*(.*)$/i.exec(line)
    if (!dialogue) continue
    const textIndex = fields.indexOf('text')
    const startIndex = fields.indexOf('start')
    const endIndex = fields.indexOf('end')
    if (textIndex < 0 || startIndex < 0 || endIndex < 0) continue
    const columns = dialogue[1].split(',')
    if (columns.length < fields.length) continue
    const textColumns = columns.length - fields.length + 1
    columns.splice(textIndex, textColumns, columns.slice(textIndex, textIndex + textColumns).join(','))
    lines.push({
      start: time(columns[startIndex].trim()),
      end: time(columns[endIndex].trim()),
      text: assText(columns[textIndex]),
    })
  }
  return lines
}

function lrcLines(source: string): Line[] {
  const tags = Array.from(source.matchAll(/^\s*\[offset:\s*([+-]?\d+)\s*\]\s*$/gim))
  const offset = Number(tags.at(-1)?.[1] ?? 0)
  const lines: Line[] = []
  for (const row of source.split('\n')) {
    let text = row.trim()
    const starts: number[] = []
    let tag = lrcStamp.exec(text)
    while (tag) {
      starts.push(Math.round(time(tag[1]) * 1000 + offset) / 1000)
      text = text.slice(tag[0].length).trimStart()
      tag = lrcStamp.exec(text)
    }
    const lyrics = text.replace(/<\d+:\d{2}(?:[.,]\d{1,3})?>/g, '')
    for (const start of starts) lines.push({ start, text: lyrics })
  }
  return lines
}

function txtLines(source: string): Line[] {
  const lines: Line[] = []
  let current: Line | undefined
  for (const row of source.split('\n')) {
    // Our writer indents continuation lines, including ones that look like timestamps.
    if (current && row.startsWith('\t')) {
      current.text += '\n' + row.slice(1)
      continue
    }
    const interval = txtRange.exec(row)
    const single = interval ? null : txtStart.exec(row)
    if (interval) {
      current = { start: time(interval[1]), end: time(interval[2]), text: interval[3] ?? '' }
      lines.push(current)
    } else if (single) {
      current = { start: time(single[1] ?? single[2]), text: single[3] }
      lines.push(current)
    } else if (current && row.trim()) {
      current.text += (current.text ? '\n' : '') + row
    }
  }
  return lines
}

const entities: Record<string, string> = {
  amp: '&',
  lt: '<',
  gt: '>',
  nbsp: '\u00A0',
  lrm: '\u200E',
  rlm: '\u200F',
}

function vttLines(source: string): Line[] {
  const blocks = source.trim().split(/\n[^\S\n]*\n+/)
  if (!/^WEBVTT(?:[ \t][^\n]*)?(?:\n|$)/.test(blocks.shift() ?? '')) return []
  const lines: Line[] = []
  for (const block of blocks) {
    const rows = block.split('\n')
    if (/^(?:NOTE|STYLE|REGION)(?:\s|$)/.test(rows[0])) continue
    const first = vttRange.exec(rows[0].trim())
    const range = first ?? vttRange.exec(rows[1]?.trim() ?? '')
    if (!range) continue
    const text = rows
      .slice(first ? 1 : 2)
      .join('\n')
      .replace(/<rt(?:\s[^>]*)?>[\s\S]*?<\/rt>/gi, '')
      .replace(/<br\s*\/?>/gi, '\n')
      .replace(/<\/?(?:[biu]|c|ruby|rt|v|lang)(?=[. \t>])[^>]*>/gi, '')
      .replace(new RegExp('<' + vttStamp + '>', 'g'), '')
      .replace(/&(amp|lt|gt|nbsp|lrm|rlm);/g, (_, name: string) => entities[name])
    lines.push({ start: time(range[1]), end: time(range[2]), text })
  }
  return lines
}

const readers: Record<Exclude<Format, 'srt'>, (source: string) => Line[]> = {
  ass: assLines,
  lrc: lrcLines,
  txt: txtLines,
  vtt: vttLines,
}

export async function readCaptions(file: File): Promise<TextCue[]> {
  const format = file.name.split('.').at(-1)?.toLowerCase()
  if (format !== 'srt' && (!format || !Object.hasOwn(readers, format))) {
    throw Error('Choose an SRT, ASS, LRC, VTT, or timecoded TXT caption file.')
  }
  const bytes = new Uint8Array(await file.arrayBuffer())
  const encoding =
    bytes[0] === 0xff && bytes[1] === 0xfe
      ? 'utf-16le'
      : bytes[0] === 0xfe && bytes[1] === 0xff
        ? 'utf-16be'
        : 'utf-8'
  let source: string
  try {
    source = new TextDecoder(encoding, { fatal: true }).decode(bytes).replace(/\r\n?/g, '\n')
  } catch {
    throw Error('Save this caption file as UTF-8 or UTF-16, then import it again.')
  }
  if (format === 'srt') return parseSrt(source)
  const cues = cueList(readers[format as Exclude<Format, 'srt'>](source))
  if (!cues.length) throw Error('This ' + format.toUpperCase() + ' file has no valid captions.')
  return cues
}

function timestamp(ms: number) {
  const seconds = Math.floor(ms / 1000)
  return (
    [Math.floor(seconds / 3600), Math.floor(seconds / 60) % 60, seconds % 60]
      .map((part) => String(part).padStart(2, '0'))
      .join(':') +
    '.' +
    String(ms % 1000).padStart(3, '0')
  )
}

function exportCues(cues: TextCue[]) {
  return cues
    .filter(
      ({ kind, text, start, end }) =>
        kind === 'caption' &&
        text.trim() &&
        Number.isFinite(start) &&
        Number.isFinite(end) &&
        start >= 0 &&
        end > start,
    )
    .sort((a, b) => a.start - b.start)
    .map((cue) => {
      const { start, end } = cue
      const text = captionText(cue)
      const from = Math.round(start * 1000)
      return {
        timing: timestamp(from) + ' --> ' + timestamp(Math.max(from + 1, Math.round(end * 1000))),
        text: text.trim().replace(/\r\n?/g, '\n'),
      }
    })
}

export function formatTxt(cues: TextCue[]): string {
  return exportCues(cues)
    .map(({ timing, text }) => timing + '\t' + text.replaceAll('\n', '\n\t') + '\n')
    .join('\n')
}

export function formatVtt(cues: TextCue[]): string {
  return (
    'WEBVTT\n\n' +
    exportCues(cues)
      .map(
        ({ timing, text }) =>
          timing +
          '\n' +
          text
            .replace(/\n(?:[^\S\n]*\n)+/g, '\n')
            .replaceAll('&', '&amp;')
            .replaceAll('<', '&lt;')
            .replaceAll('>', '&gt;') +
          '\n',
      )
      .join('\n')
  )
}
