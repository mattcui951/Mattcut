import type { Page } from '@playwright/test'
import { test, expect, fixture, type Studio } from '../studio'

/** Controls that stay cut off, covered or outside the window after scrolling what a user can scroll. */
function unreachable(page: Page) {
  return page.evaluate(() => {
    const scope = document.querySelector('dialog[open],.modal') ?? document.body
    const bad: string[] = []
    for (const el of scope.querySelectorAll<HTMLElement>('button,a[href],input:not([type=file]),select,textarea,summary,[role=switch]')) {
      if (!el.checkVisibility({ visibilityProperty: true }) || el.closest('.lane,.filmrow,.capture-visually-hidden')) continue
      const target = el instanceof HTMLInputElement && /checkbox|radio/.test(el.type) ? el.labels?.[0] ?? el : el
      const scrollers: HTMLElement[] = []
      for (let up = target.parentElement; up; up = up.parentElement)
        if (/auto|scroll/.test(getComputedStyle(up).overflow)) scrollers.push(up)
      for (const box of scrollers) {
        const a = target.getBoundingClientRect(), b = box.getBoundingClientRect()
        box.scrollBy({ behavior: 'instant', left: a.left + a.width / 2 - b.left - b.width / 2, top: a.top + a.height / 2 - b.top - b.height / 2 })
      }
      const r = target.getBoundingClientRect()
      const name = `${el.closest('[aria-label]')?.getAttribute('aria-label') ?? ''}/${el.title || el.textContent?.trim().slice(0, 30) || el.className || el.tagName}`
      const hit = (x: number, y: number) => {
        const top = document.elementFromPoint(x, y)
        return !!top && (target.contains(top) || top.contains(target) && top === target.parentElement || !!(top as HTMLElement).closest('label')?.contains(el))
      }
      const mid = [r.left + r.width / 2, r.top + r.height / 2]
      if (r.left < -1 || r.top < -1 || r.right > innerWidth + 1 || r.bottom > innerHeight + 1) bad.push(`outside the window: ${name}`)
      else if (!hit(mid[0], mid[1])) bad.push(`covered: ${name}`)
      // Beat dots sit on their beat, so the first one is half outside the lane by design.
      else if (!el.title.endsWith('Jump to beat') && (!hit(r.left + 3, mid[1]) || !hit(r.right - 3, mid[1]))) bad.push(`cut off: ${name}`)
    }
    return [...new Set(bad)]
  })
}
async function layout(s: Studio, name: string) {
  await s.page.getByTitle('Layout').click()
  await s.page.getByRole('radio', { name, exact: true }).check()
  await s.page.keyboard.press('Escape')
}
const states: Record<string, (s: Studio) => Promise<unknown>> = {
  Clip: async (s) => { await s.shots.first().click(); await s.page.locator('.right details:not([open]) > summary').evaluateAll((all) => all.forEach((e) => (e as HTMLElement).click())) },
  Audio: async (s) => { await s.tool('Audio'); await s.page.getByLabel('Add audio tracks').setInputFiles(fixture('tone.wav')); await expect(s.lane('audio')).toHaveCount(1) },
  Text: async (s) => { await s.tool('Text'); await s.click('Caption'); await s.page.locator('.right details:not([open]) > summary').evaluateAll((all) => all.forEach((e) => (e as HTMLElement).click())) },
  'Beat Cut': async (s) => { await s.tool('Beat Cut'); await s.click(/Shot length/) },
  'Projects dialog': (s) => s.click('Projects'),
  'Help dialog': (s) => s.page.getByTitle('Keyboard shortcuts and help').click(),
  'Media layout': (s) => layout(s, 'Media'),
  'Timeline layout': (s) => layout(s, 'Timeline'),
  'Tall preview layout': (s) => layout(s, 'Tall preview'),
  'Settings dialog': (s) => s.click('Settings'),
  'Scene split dialog': async (s) => { await s.tool('Clip'); await s.page.locator('.right').getByTitle('Split at scene changes').click() },
  'Import problems dialog': (s) => s.import('corrupt.mp4'),
  'Recently deleted': async (s) => {
    await s.click('Projects')
    await s.page.locator('.projects').getByTitle('Delete').first().click()
    await s.page.getByText('Recently deleted', { exact: true }).click()
    await s.page.getByRole('button', { name: /forever$/ }).first().click()
  },
  'Export dialog': (s) => s.click('Export'),
  'Record media dialog': (s) => s.click('Record media'),
  'Auto captions dialog': async (s) => { await s.tool('Text'); await s.click('Auto captions') },
  'Manage captions dialog': async (s) => { await s.tool('Text'); await s.click('Caption'); await s.click('Manage captions (1)') },
}
for (const [width, height] of [[1440, 900], [1024, 768]])
  for (const [name, prepare] of Object.entries(states))
    test(`[layout] ${name} has no control cut off or unreachable at ${width}x${height}`, async ({ studio: s, page }) => {
      await page.setViewportSize({ width, height })
      await s.start('clip.mp4', 'quad.png', 'beats.wav')
      await prepare(s)
      await expect(s.notice).toHaveCount(0, { timeout: 10_000 })
      expect(await unreachable(page)).toEqual([])
    })
