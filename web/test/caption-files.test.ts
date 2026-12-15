import assert from 'node:assert/strict'
import { test } from 'node:test'
import { formatTxt, formatVtt, readCaptions } from '../src/caption-files'
import type { TextCue } from '../src/titles'

const timedText = (cues: TextCue[]) => cues.map(({ start, end, text }) => [start, end, text])
const importText = (name: string, source: string) => readCaptions(new File([source], name))

test('ASS uses the Events format and imports UTF-16 text, commas, and explicit timing', async () => {
  const source = [
    '[Script Info]',
    'Title: Sample',
    '[Events]',
    'Format: Layer, End, Start, Text',
    'Dialogue: 0,0:00:02.00,0:00:00.25,{\\i1}Café, prêt{\\i0}\\NSecond line',
    'Comment: 0,0:00:03.00,0:00:02.00,Ignore',
    'Dialogue: 0,0:00:04.00,0:00:03.00,{\\p1}m 0 0 l 10 5{\\p0}Allez',
    'Dialogue: 0,0:00:05.00,0:70:04.00,Invalid',
  ].join('\r\n')
  const bom = Buffer.from('\uFEFF' + source, 'utf16le')
  const cues = await readCaptions(new File([Uint8Array.from(bom.swap16())], 'captions.ASS'))
  assert.deepEqual(timedText(cues), [
    [0.25, 2, 'Café, prêt\nSecond line'],
    [3, 4, 'Allez'],
  ])
  assert.ok(cues.every(({ kind }) => kind === 'caption'))
  assert.notEqual(cues[0].id, cues[1].id)
})

test('LRC applies offsets and repeated timestamps and uses an empty marker as an end', async () => {
  const cues = await importText('lyrics.lrc', [
    '[ar:Example]',
    '[00:03.40][00:01.4]<00:01.40>Encore',
    '[00:02.00]Première',
    '[00:04.00]',
    '[00:04.50]Fin',
    '[offset:-500]',
  ].join('\n'))
  assert.deepEqual(timedText(cues), [
    [0.9, 1.5, 'Encore'],
    [1.5, 2.9, 'Première'],
    [2.9, 3.5, 'Encore'],
    [4, 7, 'Fin'],
  ])
  assert.deepEqual(timedText(await importText('shifted.lrc', '[00:00]Un\n[offset:+400]')), [[0.4, 3.4, 'Un']])
})

test('TXT accepts start-only rows and explicit ranges', async () => {
  const cues = await importText('caption.txt', [
    'Opening note',
    '[00:00.25] Hola',
    'Second line',
    '00:01,125\tCafé',
    '00:00:02.345 --> 00:00:03.789',
    'Fin',
  ].join('\r'))
  assert.deepEqual(timedText(cues), [
    [0.25, 1.125, 'Hola\nSecond line'],
    [1.125, 2.345, 'Café'],
    [2.345, 3.789, 'Fin'],
  ])
})

test('TXT output round-trips literal timing-like lines, editable text, and millisecond boundaries', async () => {
  const captions = await importText('source.txt', '01:00:00.001 - 01:00:02.345\tCafé <b>&</b>\n\t\n\t00:01 Intro')
  const exportText = formatTxt([
    { ...captions[0], kind: 'title', text: 'Skip this title' },
    ...captions,
  ])
  assert.match(exportText, /^01:00:00\.001 --> 01:00:02\.345\tCafé/)
  assert.doesNotMatch(exportText, /Skip this title/)
  assert.deepEqual(timedText(await importText('roundtrip.txt', exportText)), [
    [3600.001, 3602.345, 'Café <b>&</b>\n\n00:01 Intro'],
  ])
})

test('WebVTT skips comments and styles and strips cue formatting', async () => {
  const cues = await importText('source.vtt', [
    'WEBVTT Example',
    '',
    'NOTE ignored',
    '00:00.100 --> 00:00.300',
    'Skip this',
    '',
    'STYLE',
    '::cue { color: lime }',
    '',
    'line-one',
    '00:00.180 --> 00:01.500 line:0',
    '<v Speaker><c.emphasis>Hi &amp; bye</c></v><00:00.500>',
    'Café',
  ].join('\n'))
  assert.deepEqual(timedText(cues), [[0.18, 1.5, 'Hi & bye\nCafé']])
})

test('WebVTT export escapes literal markup and excludes titles', async () => {
  const caption: TextCue = { id: 'caption', kind: 'caption', start: 0.123, end: 2, text: '<b>Keep literal & --> symbols</b>' }
  const vtt = formatVtt([{ ...caption, kind: 'title', text: 'Skip title' }, caption])
  assert.match(vtt, /^WEBVTT\n\n00:00:00\.123 --> 00:00:02\.000/)
  assert.match(vtt, /&lt;b&gt;Keep literal &amp; --&gt; symbols&lt;\/b&gt;/)
  assert.doesNotMatch(vtt, /Skip title/)
  assert.deepEqual(timedText(await importText('roundtrip.vtt', vtt)), timedText([caption]))
})

test('SRT still dispatches to the existing parser and unsupported or untimed files fail', async () => {
  const cues = await importText('Captions.SRT', '\uFEFF1\r\n00:00:00,100 --> 00:00:01,200\r\n<b>Hola</b>')
  assert.deepEqual(timedText(cues), [[0.1, 1.2, 'Hola']])
  await assert.rejects(importText('captions.doc', '00:01 Hello'), /Choose an SRT/)
  await assert.rejects(importText('captions.txt', 'Untimed transcript'), /no valid captions/)
  await assert.rejects(importText('captions.vtt', '00:00.000 --> 00:01.000\nMissing header'), /no valid captions/)
  await assert.rejects(readCaptions(new File([new Uint8Array([0xff])], 'broken.txt')), /UTF-8 or UTF-16/)
})
