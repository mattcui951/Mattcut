import { test } from 'node:test'
import assert from 'node:assert/strict'
import { captionText, formatSrt, type TextCue } from '../src/titles'
import { formatTxt, formatVtt } from '../src/caption-files'
import { labelSpeakers, renameSpeaker, translatedCues } from '../src/caption-track'

const cue: TextCue = { kind: 'caption', id: 'a', text: 'Hello', start: 0.31, end: 2.05 }
test('one label per cue and one rename across a speaker, with silent cues left unassigned', () => {
  const cues = labelSpeakers([cue, cue, cue, cue], [1, 2, 1, 0])
  assert.deepEqual(
    renameSpeaker(cues, 'Speaker 1', ' Chris ').map((c) => captionText(c)),
    ['Chris: Hello', 'Speaker 2: Hello', 'Chris: Hello', 'Hello'],
  )
  assert.throws(() => labelSpeakers([cue], [0]))
  assert.throws(() => labelSpeakers([cue], []))
})
test('bilingual output agrees across the canvas and all subtitle formats', () => {
  const [translated] = translatedCues([{ ...cue, speaker: 'Mia' }], ['Bonjour'], 'en', 'fr', 'both')
  assert.equal(captionText(translated), 'Mia: Hello\nBonjour')
  assert.equal(captionText(translated, 'original'), 'Mia: Hello')
  assert.equal(captionText(translated, 'translated'), 'Mia: Bonjour')
  assert.equal(captionText({ ...translated, hideSpeaker: true }), 'Hello\nBonjour')
  assert.match(formatVtt([translated]), /00:00:00\.310 --> 00:00:02\.050\nMia: Hello\nBonjour/)
  assert.match(formatSrt([translated]), /00:00:00,310 --> 00:00:02,050\r\nMia: Hello\r\nBonjour/)
  assert.match(formatTxt([translated]), /Mia: Hello\n\tBonjour/)
})
test('incomplete translations do not replace usable cues or change titles', () => {
  const title: TextCue = { ...cue, kind: 'title' }
  const empty = { ...cue, text: ' ' }
  const original = [title, empty, cue]
  const result = translatedCues(original, ['Bonjour'], 'en', 'fr', 'translated')
  assert.equal(result[0], title)
  assert.equal(result[1], empty)
  assert.equal(result[2].text, 'Hello')
  assert.equal(result[2].translation?.source, 'Hello')
  assert.throws(() => translatedCues(original, [], 'en', 'fr', 'translated'))
  assert.throws(() => translatedCues(original, ['A', 'B'], 'en', 'fr', 'both'))
})
