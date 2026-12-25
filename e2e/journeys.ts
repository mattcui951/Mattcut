import { test as base, expect, framePixel, probe, type Studio } from './studio'

/** Closes the app and opens it again on the same saved data. */
export type Restart = () => Promise<Studio>
const undo = (s: Studio) => s.page.getByTitle('Undo (Ctrl+Z)')
const redo = (s: Studio) => s.page.getByTitle('Redo (Ctrl+Y or Ctrl+Shift+Z)')
const content = async (s: Studio) => {
  await s.saved()
  const draft = await s.draft()
  delete draft.updated
  delete draft.revision
  // Object URLs are new after every start.
  return JSON.parse(JSON.stringify(draft, (key, value) => (key === 'url' ? undefined : value)))
}

/** The four journeys run unchanged in the browser and in the desktop app. */
export const journeys: Record<string, (s: Studio, restart: Restart) => Promise<void>> = {
  'import, edit and export': async (s) => {
    base.slow()
    await s.start('测试 视频 clip.mp4', 'quad.png')
    await expect(s.shots).toHaveCount(2)
    // Cut the 3 s video at 1 s and drop its second half.
    await s.seek(1)
    await s.page.keyboard.press('Control+b')
    await expect(s.shots).toHaveCount(3)
    await s.shots.nth(1).click()
    await s.page.keyboard.press('Delete')
    await expect(s.shots).toHaveCount(2)
    await s.tool('Text')
    await s.page.locator('.ruler').click({ position: { x: 1, y: 5 } })
    await s.click('Title')
    await s.page.getByLabel('Title text', { exact: true }).fill('Journey 旅程')
    await s.saved()
    const length = (await s.draft()).duration
    const file = await s.exportVideo()
    const result = probe(file.path)
    expect(Math.abs(result.duration - length), `exported ${result.duration}s of ${length}s`).toBeLessThanOrEqual(0.2)
    expect([result.width, result.height]).toEqual([1280, 720])
    expect(result.video).toBeTruthy()
    expect(result.audio).toBeTruthy()
    const [r, , b] = framePixel(file.path, 0.5, 0.1, 0.2)
    expect(r > 200 && b < 60, 'the video shows its red left half').toBe(true)
    const [r2, g2, b2] = framePixel(file.path, length - 0.5, 0.9, 0.9)
    expect(r2 > 200 && g2 > 200 && b2 < 80, 'the picture follows with its yellow corner').toBe(true)
  },
  'save, close and reopen': async (s, restart) => {
    await s.start('测试 视频 clip.mp4', 'quad.png', 'tone.wav')
    await s.seek(1)
    await s.page.keyboard.press('Control+b')
    await s.tool('Text')
    await s.click('Title')
    const before = await content(s)
    const look = await s.picture()
    const file = await s.download(() => s.page.keyboard.press('Control+s'))
    const again = await restart()
    await expect(again.shots).toHaveCount(3)
    expect(await content(again)).toEqual(before)
    await again.seek(1)
    expect(await again.picture()).toBe(look)
    // The saved file opens as a separate draft with the same content.
    await again.click('Projects')
    await again.click('New project')
    await expect(again.shots).toHaveCount(0)
    await again.click('Projects')
    await again.page.getByLabel('Open MattCut project').setInputFiles(file.path)
    await again.idle()
    await expect(again.shots).toHaveCount(3)
    const copy = await content(again)
    expect([copy.segments.length, copy.texts.length, copy.duration, copy.clips.map((c: { name: string }) => c.name), copy.song.name])
      .toEqual([before.segments.length, before.texts.length, before.duration, before.clips.map((c: { name: string }) => c.name), before.song.name])
  },
  'undo all, then redo all': async (s) => {
    await s.start()
    const first = await content(s)
    await s.import('clip.mp4', 'quad.png')
    await s.seek(1)
    await s.page.keyboard.press('Control+b')
    await s.shots.nth(1).click()
    await s.section('Color')
    await s.page.getByRole('slider', { name: 'Brightness' }).press('End')
    await s.page.keyboard.press('m')
    await s.tool('Text')
    await s.click('Title')
    await s.page.getByLabel('Title text', { exact: true }).fill('Undo me')
    await s.shots.first().click()
    await s.page.keyboard.press('Delete')
    const last = await content(s)
    expect(last).not.toEqual(first)
    let steps = 0
    while (await undo(s).isEnabled()) { await undo(s).click(); steps++ }
    expect(steps).toBeGreaterThanOrEqual(6)
    expect(await content(s)).toEqual(first)
    await expect(s.shots).toHaveCount(0)
    let forward = 0
    while (await redo(s).isEnabled()) { await redo(s).click(); forward++ }
    expect(forward).toBe(steps)
    expect(await content(s)).toEqual(last)
  },
  'import of a corrupt file': async (s) => {
    await s.start('quad.png')
    const before = await content(s)
    await s.import('corrupt.mp4')
    const problems = s.dialog('Some files could not be added')
    await expect(problems).toContainText('corrupt.mp4 is not a video, picture or sound file')
    await problems.getByTitle('Close').click()
    expect(await content(s)).toEqual(before)
    await s.import('测试 视频 clip.mp4')
    await expect(s.shots).toHaveCount(2)
    await s.expectDraft((d) => d.clips.at(-1).name, '测试 视频 clip.mp4')
  },
}
