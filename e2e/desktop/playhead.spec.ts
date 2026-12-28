import { framePixel, type Draft, type RGB } from '../studio'
import { openProject, project, shot } from '../project'
import { expect, test } from './app'

// The case as it was seen, with H.264 videos: after 180 steps the label showed 6 s and the preview the shot before the cut.
test('180 steps to a cut at 6 s show the new shot, and Freeze frame, a marker and the export take it', async ({ app: s }, info) => {
  const red: RGB = [255, 0, 0]
  await openProject(s, info, project({ segments: [shot('old', 'other', 0, 6), shot('new', 'clip', 6, 9)] }, 'clip.mp4', 'silent.mp4'))
  for (let i = 0; i < 180; i++) await s.page.keyboard.press('ArrowRight')
  await s.expectPixel(0.25, 0.25, red, 30)
  await s.page.keyboard.press('Shift+M')
  await s.expectDraft((d) => d.markers, [6])
  await s.page.keyboard.press('Shift+F')
  await s.idle()
  await s.expectDraft((d) => d.segments.map((one: Draft) => [one.start, one.end]), [[0, 6], [6, 9], [9, 12]])
  await s.expectPixel(0.25, 0.25, red, 30)
  await s.saved()
  const { path } = await s.exportVideo()
  const color = framePixel(path, 6.001, 0.25, 0.25)
  expect(color[0] > 200 && color[1] < 60, 'the picture in the export is of the new shot: ' + color).toBe(true)
})
