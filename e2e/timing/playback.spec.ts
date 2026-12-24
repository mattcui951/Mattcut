import { expectVideos, makeCopy, numbered, playing, renderAll, renderedLines, until, watchVideos } from '../cache'
import { openProject, project, shot } from '../project'
import { test, expect, type Studio } from '../studio'

// These tests look at every picture of a playback, so nothing else may use the processor.
const quality = (s: Studio, name: 'Automatic' | 'Full') => s.page.getByLabel('Preview quality').selectOption(name)
const two = [shot('a', 'clip', 0, 5), shot('b', 'clip', 5, 8, { offset: 5 })]

// Each has a page of its own, because the clock of a muted test browser slows down after about 25 seconds of playback.
for (const [name, change] of [
  ['cut without parts', undefined],
  ['part to part', undefined],
  ['part to live', 7],
  ['live to part', 2],
] as const)
  test('[PRT-09] rendered parts show the same pictures as the timeline: ' + name, async ({ studio: s, page }, info) => {
    await s.open()
    await openProject(s, info, project({ segments: two }, 'numbers long.mp4'), name + '.mattcut')
    if (name !== 'cut without parts') await renderAll(s, 2)
    if (change) {
      // A split keeps every picture, but the part no longer counts.
      await s.seek(change)
      await page.keyboard.press('b')
      await expect(renderedLines(s)).toHaveCount(1)
    }
    await page.keyboard.press('Home')
    await expect.poll(async () => (await numbered(s)).frame).toBe(0)
    const seen = await playing(s, async () => {
      await page.keyboard.press('p')
      await until(s, 7.8)
      await page.keyboard.press('k')
    })
    const list = seen.map(({ frame }) => frame)
    expect(list).not.toContain(-1)
    expect(list.flatMap((frame, i) => (frame < list[i - 1] ? [`${list[i - 1]} to ${frame}`] : []))).toEqual([])
    const near = seen.filter(({ frame }) => frame > 140 && frame < 165)
    const gaps = near.slice(1).map(({ frame }, i) => frame - near[i].frame), holds = new Map<number, number>()
    for (const [i, { at, frame }] of near.entries()) if (near[i + 1]) holds.set(frame, (holds.get(frame) ?? 0) + near[i + 1].at - at)
    console.log(name, 'largest step in frames', Math.max(...gaps), 'longest hold in ms', Math.round(Math.max(...holds.values())))
    expect(Math.max(...gaps)).toBeLessThanOrEqual(2)
  })

test('[CPY-09] the preview changes between copy and original during playback without an empty picture', async ({ studio: s, page }) => {
  await watchVideos(page)
  await s.start('numbers.mp4')
  await makeCopy(s, 'numbers.mp4')
  await quality(s, 'Full')
  await page.getByLabel('Preview quality').blur()
  await page.keyboard.press('Home')
  await expectVideos(page, 720)
  const seen = await playing(s, async () => {
    await page.keyboard.press('p')
    await until(s, 1)
    await quality(s, 'Automatic')
    await expectVideos(page, 540)
    await quality(s, 'Full')
    await expectVideos(page, 720)
    await expect(page.getByTitle('Play (Space)')).toBeVisible()
  })
  const list = seen.map(({ frame }) => frame)
  expect(list).not.toContain(-1)
  // The end stands still at the last picture of the timeline.
  expect(list.filter((frame, i) => frame < list[i - 1])).toEqual([])
  expect(Math.max(...list)).toBeGreaterThan(115)
})

test('[CPY-10] a copy that ends before its clip holds its last picture, and a longer shot begins again', async ({ studio: s, page }, info) => {
  await watchVideos(page)
  await s.open()
  await openProject(s, info, project({ segments: [shot('a', 'clip', 0, 6)] }, 'numbers long sound.mp4'))
  await makeCopy(s, 'numbers long sound.mp4')
  await expectVideos(page, 540)
  const seen = await playing(s, async () => {
    await page.keyboard.press('p')
    await until(s, 5.2)
    await page.keyboard.press('k')
  })
  const list = seen.map(({ frame }) => frame)
  expect(list).not.toContain(-1)
  // From 2 to 4.2 seconds the last picture stays.
  const held = seen.filter(({ frame }) => frame === 59)
  expect(held.at(-1)!.at - held[0].at).toBeGreaterThan(1900)
  expect(list.filter((frame, i) => frame < list[i - 1])).toHaveLength(1)
  expect(list.at(-1)).toBeGreaterThan(20)
})
