import assert from 'node:assert/strict'
import { test } from 'node:test'
import { drawTitles, formatSrt, parseSrt, readSrt, titleStyle, type TextCue } from '../src/titles'
import { captionTemplates } from '../src/caption-templates'

function canvas(width: number, height: number) {
  const text: { string: string; x: number; y: number; direction: CanvasDirection }[] = []
  const plates: number[][] = []
  const ctx = {
    canvas: { width, height },
    font: '',
    direction: 'ltr' as CanvasDirection,
    fontSize() { return Number(this.font.match(/([\d.]+)px/)?.[1]) },
    measureText(string: string) { return { width: Array.from(string).length * this.fontSize() * 0.6 } },
    fillText(string: string, x: number, y: number) { text.push({ string, x, y, direction: this.direction }) },
    fillRect(...rect: number[]) { plates.push(rect) },
    save() {},
    restore() {},
  }
  return { ctx: ctx as unknown as CanvasRenderingContext2D, text, plates }
}

test('SRT import accepts BOM, mixed line endings, multiline Unicode, and optional positions', () => {
  const result = parseSrt('\uFEFF2\r\n00:00:02,450 --> 00:00:04,000 X1:10 X2:30\r\n<b>Café</b>\r\nمرحبا\r\n\r\n00:00:00.000 --> 00:00:01.500\rHola\n\n4\n00:00:05,000 --> 00:00:04,000\nInvalid')
  assert.deepEqual(result.map(({ id, ...cue }) => cue), [
    { start: 0, end: 1.5, text: 'Hola', kind: 'caption' },
    { start: 2.45, end: 4, text: 'Café\nمرحبا', kind: 'caption' },
  ])
  assert.notEqual(result[0].id, result[1].id)
})

test('SRT import rejects files with no valid cues', () => {
  assert.throws(() => parseSrt('lyrics only'), /no valid captions/)
  assert.throws(() => parseSrt('1\n00:60:10,000 --> 02:02:00,000\nInvalid'), /no valid captions/)
})

test('SRT file import detects UTF-16 BOMs', async () => {
  const content = '\uFEFF00:00:00,000 --> 00:00:01,000\nمرحبا'
  const littleEndian = Buffer.from(content, 'utf16le')
  const bigEndian = Buffer.from(littleEndian).swap16()
  for (const encoded of [littleEndian, bigEndian]) {
    const cues = await readSrt(new Blob([Uint8Array.from(encoded)]))
    assert.equal(cues[0].text, 'مرحبا')
  }
})

test('SRT export preserves caption timing and Unicode, omitting titles and empty cues', () => {
  const cues = parseSrt('00:00:00,100 --> 00:00:01,321\nPrêt\nlisto\n\n01:00:00,000 --> 01:00:01,000\nمرحبا')
  const srt = formatSrt([
    ...cues.slice().reverse(),
    { ...cues[0], kind: 'title' },
    { ...cues[0], text: '' },
  ])
  assert.match(srt, /^1\r\n00:00:00,100 --> 00:00:01,321\r\nPrêt\r\nlisto/)
  assert.deepEqual(parseSrt(srt).map(({ id, ...cue }) => cue), cues.map(({ id, ...cue }) => cue))
})

test('canvas draws every active cue at start and excludes cues at their end', () => {
  const cue: TextCue = { id: 'a', start: 1, end: 2, text: 'Opening', kind: 'title' }
  const { ctx, text, plates } = canvas(1920, 1080)
  drawTitles(ctx, [cue], 0.99)
  drawTitles(ctx, [cue], 2)
  assert.equal(text.length, 0)
  drawTitles(ctx, [cue, { ...cue, id: 'b', kind: 'caption', text: 'مرحبا' }], 1)
  assert.deepEqual(text.map((line) => [line.string, line.direction]), [['Opening', 'ltr'], ['مرحبا', 'rtl']])
  assert.equal(plates.length, 1)
  assert.ok(text[1].y > text[0].y)
})

test('canvas wraps graphemes on portrait footage and scales with output resolution', () => {
  const large = canvas(1080, 1920)
  const small = canvas(540, 960)
  const repeat = 'e\u0301'.repeat(18)
  const cue: TextCue = { id: 'a', start: 0, end: 2, text: `Intro\n${repeat}`, size: 18, kind: 'title', backplate: true, position: 'top', align: 'right' }
  drawTitles(large.ctx, [cue], 1)
  drawTitles(small.ctx, [cue], 1)
  assert.equal(large.text[0].string, 'Intro')
  assert.ok(large.text.length > 2)
  assert.equal(large.text.slice(1).map((line) => line.string).join(''), repeat)
  assert.ok(large.text.slice(1).every((line) => line.string.endsWith('\u0301')))
  assert.deepEqual(large.text.map(({ x, y }) => [x, y]), small.text.map(({ x, y }) => [x * 2, y * 2]))
  assert.ok(large.plates.every(([left, , width]) => left >= 0 && left + width <= 1080))
})

test('legacy effects resolve to independent controls and explicit overrides win', () => {
  const cue: TextCue = { id: 'a', start: 0, end: 2, text: 'Legacy', kind: 'title', effect: 'outline' }
  assert.equal(titleStyle(cue).outlineEnabled, true)
  assert.equal(titleStyle({ ...cue, effect: 'shadow' }).shadowEnabled, true)
  const mixed = titleStyle({ ...cue, outlineEnabled: false, shadowEnabled: true })
  assert.equal(mixed.outlineEnabled, false)
  assert.equal(mixed.shadowEnabled, true)
})

test('caption templates replace appearance fields without moving or rewriting cues', () => {
  const cue: TextCue = {
    id: 'a', start: 0.5, end: 2, text: 'First line', kind: 'caption', position: 'top',
    effect: 'glow', shadowEnabled: true,
  }
  const updated = { ...cue, ...captionTemplates.mint.style }
  assert.equal(updated.id, cue.id)
  assert.equal(updated.start, cue.start)
  assert.equal(updated.end, cue.end)
  assert.equal(updated.text, cue.text)
  assert.equal(updated.position, cue.position)
  assert.equal(updated.effect, 'plain')
  assert.equal(updated.shadowEnabled, false)
  assert.equal(updated.outlineEnabled, true)
  assert.equal(updated.letterSpacing, 5)
})
