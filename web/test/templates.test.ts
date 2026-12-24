import assert from 'node:assert/strict'
import { test } from 'node:test'
import { patchShot } from '../src/editing'
import { blank, type Media } from '../src/project'
import { Composition, visualDefaults, visualGeometry } from '../src/render-composition'
import { patchTrack } from '../src/tracks'
import { createTemplate, replaceTemplateSlot, templateDuration, templates, templateSlots } from '../src/templates'

const original: Media = {
  id: 'original', name: 'Original.mp4', kind: 'video', duration: 2,
  width: 1920, height: 1080, url: '/original.mp4', thumb: '',
}
const replacement: Media = {
  id: 'replacement', name: 'Replacement.jpg', kind: 'image', duration: 5,
  width: 1000, height: 1000, url: '/replacement.jpg', thumb: '',
}

test('each template creates a separate draft with contiguous native clips, slots and editable titles', () => {
  const source = { ...blank(), clips: [original, { ...replacement, offline: true }] }
  assert.deepEqual(templateSlots(source), [])
  for (const recipe of templates) {
    const draft = createTemplate(recipe, source)
    assert.notEqual(draft.id, source.id)
    assert.equal(draft.ratio, recipe.ratio)
    assert.equal(draft.duration, templateDuration(recipe))
    assert.deepEqual(draft.clips, [original])
    assert.deepEqual(draft.segments.map((shot) => shot.start), [0, ...draft.segments.slice(0, -1).map((shot) => shot.end)])
    assert.equal(templateSlots(draft).length, draft.segments.length + draft.overlays!.length)
    assert.equal(draft.texts?.[0].kind, 'title')
    assert.equal(new Composition(draft).frame(0.5).texts[0].text, recipe.title.text)
    assert.deepEqual(source.segments, [])
  }
})

test('replacement changes only the second slot even when all timeline items share a source', () => {
  const recipe = templates.find((item) => item.id === 'two-views')!
  const draft = createTemplate(recipe, { clips: [original] })
  const second = draft.segments[1]
  const styled = patchShot(draft, second, { visual: { ...second.visual, cropLeft: 0.2 }, speed: 0.5 })
  const replaced = replaceTemplateSlot(styled, second.id, replacement)
  assert.equal(replaced.duration, draft.duration)
  assert.equal(replaced.segments[0], styled.segments[0])
  assert.equal(replaced.overlays, styled.overlays)
  assert.equal(replaced.texts, styled.texts)
  assert.deepEqual(replaced.segments[1], { ...styled.segments[1], clipId: replacement.id })
  assert.equal(styled.segments[1].clipId, original.id)
  assert.deepEqual(replaced.clips, [original, replacement])

  const frame = new Composition(replaced).frame(second.start + 0.5)
  assert.equal(frame.current?.clip, replacement)
  assert.equal(frame.overlays[0].clip, original)
  assert.equal(new Composition(replaced).frame(0.5).current?.clip, original)
  assert.equal(frame.current?.segment.visual?.cropLeft, 0.2)
  const geometry = visualGeometry(1000, 1000, 600, 600, { ...visualDefaults, ...frame.current?.segment.visual })
  assert.equal(geometry.sourceX, 200)
  assert.equal(geometry.cropWidth, 800)

  const third = { ...original, id: 'third' }
  const again = replaceTemplateSlot(replaced, second.id, third)
  assert.equal(again.segments[1].clipId, third.id)
  assert.deepEqual(again.clips, [original, replacement, third])
})

test('overlay replacement preserves placement and respects locked shots and the main-track lock', () => {
  const recipe = templates.find((item) => item.id === 'two-views')!
  const draft = createTemplate(recipe, { clips: [original] })
  const inset = draft.overlays![0]
  const locked = patchTrack(draft, 'main', { locked: true })
  assert.throws(() => replaceTemplateSlot(locked, draft.segments[0].id, replacement), /Unlock/)
  assert.throws(() => replaceTemplateSlot(draft, 'missing', replacement), /no longer on the timeline/)
  const replaced = replaceTemplateSlot(locked, inset.id, replacement)
  assert.equal(replaced.segments, draft.segments)
  assert.deepEqual(replaced.overlays![0], { ...inset, clipId: replacement.id })
  assert.throws(
    () => replaceTemplateSlot({ ...draft, overlays: [{ ...inset, locked: true }] }, inset.id, replacement),
    /Unlock/,
  )
})
