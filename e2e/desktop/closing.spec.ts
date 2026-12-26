import { existsSync } from 'node:fs'
import { join } from 'node:path'
import { failSaves, holdSaves, release } from '../saves'
import { expect } from '../studio'
import { test, type DesktopStudio } from './app'

const saving = (s: DesktopStudio) => s.dialog('Saving your project')
const failed = (s: DesktopStudio) => s.dialog('Your last changes are not saved')
const flip = (s: DesktopStudio) => s.page.getByLabel('Flip horizontally')
/** The cross of the window, or Alt+F4. */
const cross = (s: DesktopStudio) => s.app.evaluate(({ BrowserWindow }) => {
  BrowserWindow.getAllWindows().find((one) => one.webContents.getURL() === 'mattcut://app/mattcut/')!.close()
}).catch(() => {})
const quit = (s: DesktopStudio) => s.app.evaluate(({ app }) => app.quit()).catch(() => {})
const ended = (s: DesktopStudio) => s.app.waitForEvent('close', { timeout: 30_000 })
const windows = (s: DesktopStudio) => s.app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().length)
const boxes = async (s: DesktopStudio) => (await s.native()).messageBoxes
/** Clicks on the cross again and again, until the page has said that its question is open. */
async function insist(s: DesktopStudio) {
  await s.page.evaluate(() => {
    const page = (window as unknown as { mattcutClosing: { asks: () => boolean } }).mattcutClosing, { asks } = page
    page.asks = () => { const open = asks(); Object.assign(window, { asked: open }); return open }
  })
  await expect.poll(async () => {
    await cross(s)
    return s.page.evaluate(() => (window as unknown as { asked?: boolean }).asked)
  }, { intervals: [50] }).toBe(true)
  expect(await boxes(s)).toEqual([])
}
/** One picture, saved, and then one edit. */
async function editWith(s: DesktopStudio, stop: (page: DesktopStudio['page']) => Promise<unknown>) {
  await s.start('quad.png')
  await stop(s.page)
  await flip(s).click()
  await expect(flip(s)).toHaveAttribute('aria-pressed', 'true')
}
async function expectFlipped(s: DesktopStudio, on = true) {
  await expect(s.shots).toHaveCount(1)
  await expect(flip(s)).toHaveAttribute('aria-pressed', String(on))
}

test('[DSK-42] closing with everything saved asks nothing', async ({ app: s, launch }) => {
  await s.start('quad.png')
  await flip(s).click()
  await s.saved()
  const asked: string[] = []
  s.page.on('console', (message) => { if (message.text() === 'a dialog opened') asked.push(message.text()) })
  await s.page.evaluate(() => {
    const { showModal } = HTMLDialogElement.prototype
    HTMLDialogElement.prototype.showModal = function () {
      console.log('a dialog opened')
      showModal.call(this)
    }
  })
  const end = ended(s)
  await cross(s)
  await end
  expect(asked).toEqual([])
  await expectFlipped(await launch(s.profile))
})

test('[DSK-43] a long save shows a dialog, and MattCut closes by itself after it', async ({ app: s, launch }) => {
  await editWith(s, holdSaves)
  await s.click('Projects')
  // The question comes a little after the first click.
  await insist(s)
  // On top of the open panel.
  await expect(saving(s)).toBeVisible()
  await expect(saving(s).locator('p')).toHaveText('MattCut closes by itself when everything is saved.')
  await expect(saving(s).getByRole('button')).toHaveText(['Keep editing', 'Close without saving'])
  await expect(s.button('Keep editing', saving(s))).toBeFocused()
  await cross(s)
  await expect(s.page.locator('dialog[open]')).toHaveCount(1)
  const end = ended(s)
  await release(s.page)
  await end
  await expectFlipped(await launch(s.profile))
})

test('[DSK-44] Keep editing and Escape call the closing off, and a later one works', async ({ app: s, launch }) => {
  await editWith(s, holdSaves)
  await cross(s)
  await s.button('Keep editing', saving(s)).click()
  await expect(saving(s)).toHaveCount(0)
  await cross(s)
  await expect(saving(s)).toBeVisible()
  await s.page.keyboard.press('Escape')
  await expect(saving(s)).toHaveCount(0)
  await release(s.page)
  await s.saved()
  // It did not close by itself.
  await s.page.getByLabel('Flip vertically').click()
  await s.saved()
  expect(await windows(s)).toBe(1)
  const end = ended(s)
  await cross(s)
  await end
  const again = await launch(s.profile)
  await expectFlipped(again)
  await expect(again.page.getByLabel('Flip vertically')).toHaveAttribute('aria-pressed', 'true')
})

test('[DSK-45] Close without saving gives up the last change', async ({ app: s, launch }) => {
  await editWith(s, holdSaves)
  await cross(s)
  const end = ended(s)
  await s.button('Close without saving', saving(s)).click().catch(() => {})
  await end
  await expectFlipped(await launch(s.profile), false)
})

test('[DSK-46] a save that fails is told with its reason and every way on', async ({ app: s, launch }) => {
  await editWith(s, holdSaves)
  await cross(s)
  await expect(saving(s)).toBeVisible()
  await release(s.page, true)
  const reason = 'MattCut keeps trying. To be safe, save the project as a file.'
  await expect(failed(s).locator('p')).toHaveText([reason, 'If you close now, they are lost.'])
  await expect(failed(s).getByRole('button')).toHaveText(['Try again', 'Save as file', 'Keep editing', 'Close without saving'])
  await expect(s.button('Try again', failed(s))).toBeFocused()
  await s.button('Try again', failed(s)).click()
  await expect(failed(s).getByRole('alert')).toHaveText('Still not saved. ' + reason)
  const { name } = await s.download(() => s.button('Save as file', failed(s)).click())
  expect(name).toMatch(/\.mattcut$/)
  await expect(failed(s)).toBeVisible()
  await s.button('Keep editing', failed(s)).click()
  await expect(failed(s)).toHaveCount(0)
  await cross(s)
  await expect(failed(s)).toBeVisible()
  await release(s.page)
  const end = ended(s)
  await s.button('Try again', failed(s)).click().catch(() => {})
  await end
  await expectFlipped(await launch(s.profile))
})

test('[DSK-54] MattCut closes by itself when a later try of a failed save works', async ({ app: s, launch }) => {
  await editWith(s, failSaves)
  await insist(s)
  await expect(failed(s)).toBeVisible()
  await release(s.page)
  await ended(s)
  await expectFlipped(await launch(s.profile))
})

test('[DSK-47] Quit goes on as a quit, and the cross closes only its window', async ({ app: s, launch }) => {
  /** A quit closes this window too. */
  const openSecond = () => s.app.evaluate(({ BrowserWindow }) => { new BrowserWindow({ show: false }) })
  await s.start('quad.png')
  await openSecond()
  await holdSaves(s.page)
  await flip(s).click()
  await quit(s)
  await expect(saving(s)).toBeVisible()
  expect(await windows(s), 'nothing is closed before the save').toBe(2)
  await s.button('Keep editing', saving(s)).click()
  await release(s.page)
  await s.saved()
  await s.app.evaluate(({ app }) => {
    Object.assign(globalThis, { quits: 0 })
    app.on('before-quit', () => { (globalThis as unknown as { quits: number }).quits++ })
  })
  const closed = s.page.waitForEvent('close')
  await cross(s)
  await closed
  expect(await s.app.evaluate(() => (globalThis as unknown as { quits: number }).quits), 'the quit was called off').toBe(0)
  expect(await windows(s)).toBe(1)
  let end = ended(s)
  await quit(s)
  await end

  s = await launch(s.profile)
  await expectFlipped(s)
  await openSecond()
  await holdSaves(s.page)
  await flip(s).click()
  end = ended(s)
  await quit(s)
  await expect(saving(s)).toBeVisible()
  await release(s.page)
  await end
})

test('[DSK-48] a restart waits for the save, and is forgotten with Keep editing', async ({ app: s, launch }) => {
  const relaunched = () => existsSync(join(s.profile, 'relaunched'))
  await editWith(s, holdSaves)
  await s.reply({ box: 0 })
  await s.menu('Performance', 'Decode Video on Graphics Card')
  await expect(saving(s)).toBeVisible()
  expect((await boxes(s)).map(({ detail }) => detail)).toEqual(['A running export or recording stops.'])
  expect(relaunched()).toBe(false)
  await s.button('Keep editing', saving(s)).click()
  await release(s.page)
  await s.saved()
  let end = ended(s)
  await cross(s)
  await end
  expect(relaunched()).toBe(false)

  s = await launch(s.profile)
  await expectFlipped(s)
  await holdSaves(s.page)
  await flip(s).click()
  await s.reply({ box: 0 })
  end = ended(s)
  await s.menu('Performance', 'Decode Video on Graphics Card')
  await expect(saving(s)).toBeVisible()
  expect(relaunched()).toBe(false)
  await release(s.page)
  await end
  expect(relaunched()).toBe(true)
  await expectFlipped(await launch(s.profile), false)
})

test('[DSK-49] a page that does not answer is asked again with Wait', async ({ app: s, launch }) => {
  await editWith(s, holdSaves)
  await s.reply({ box: 0 })
  await s.page.evaluate(() => {
    const page = (window as unknown as { mattcutClosing: { state: () => unknown } }).mattcutClosing, { state } = page
    Object.assign(window, { answer: () => { page.state = state } })
    page.state = () => new Promise(() => {})
  })
  await cross(s)
  await expect.poll(async () => (await boxes(s)).length, { timeout: 15_000 }).toBe(1)
  expect((await boxes(s))[0]).toMatchObject({
    message: 'MattCut is not answering.', detail: 'If you close it now, your last changes may be lost.', buttons: ['Wait', 'Close anyway'], defaultId: 0, cancelId: 0,
  })
  await s.page.evaluate(() => (window as unknown as { answer: () => void }).answer())
  // It answers the question after the next one at the latest, and then the save is all that is waited for.
  await expect(saving(s)).toBeVisible({ timeout: 15_000 })
  const end = ended(s)
  await release(s.page)
  await end
  await expectFlipped(await launch(s.profile))
})

test('[DSK-50] Close anyway closes a page that hangs', async ({ app: s }) => {
  await editWith(s, holdSaves)
  await s.reply({ box: 1 })
  await s.page.evaluate(() => { setTimeout(() => { for (;;); }) })
  const end = ended(s)
  await cross(s)
  await end
})

test('[DSK-55] a page without its interface can be closed while the save fails', async ({ app: s }) => {
  await editWith(s, failSaves)
  await expect(s.page.locator('.saved')).toHaveText('Not saved')
  await s.reply({ box: 0 })
  s.expected.push(/not in a Document/, /not a child of this node/)
  await s.page.evaluate(() => document.getElementById('root')!.replaceChildren())
  await expect.poll(async () => {
    await cross(s)
    return (await boxes(s)).length
  }, { timeout: 15_000, intervals: [200] }).toBe(1)
  expect((await boxes(s))[0]).toMatchObject({ message: 'MattCut is not answering.', buttons: ['Wait', 'Close anyway'] })
  expect(await windows(s)).toBe(1)
  // Wait changes nothing, and a later close asks again.
  const end = ended(s)
  await s.reply({ box: 1 })
  await cross(s)
  await end
})

test('[DSK-51] a page that has crashed closes at once', async ({ app: s }) => {
  await editWith(s, holdSaves)
  const crashed = s.page.waitForEvent('crash')
  await s.app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].webContents.forcefullyCrashRenderer())
  await crashed
  await s.app.evaluate(({ dialog }) => { dialog.showMessageBox = () => new Promise(() => {}) })
  const end = ended(s)
  await cross(s)
  await end
})

test('[DSK-52] the end of the Windows session waits while something is not saved', async ({ app: s, launch }) => {
  /** Never the real one: only what the window hears of it. */
  const held = () => s.app.evaluate(({ BrowserWindow }) => {
    let kept = false
    BrowserWindow.getAllWindows()[0].emit('query-session-end', { preventDefault: () => { kept = true }, reasons: ['logoff'] })
    return kept
  })
  await s.start('quad.png')
  await s.saved()
  await expect.poll(held).toBe(false)
  await failSaves(s.page, 'QuotaExceededError')
  await flip(s).click()
  await expect(s.page.locator('.saved')).toHaveText('Not saved')
  expect(await held()).toBe(true)
  await expect(failed(s)).toBeVisible()
  await failed(s).getByRole('button', { name: 'Keep editing' }).click()
  await release(s.page)
  await s.notice.getByRole('button', { name: 'Try again' }).click()
  await s.saved()
  await expect.poll(held).toBe(false)
  await holdSaves(s.page)
  await s.page.getByLabel('Flip vertically').click()
  await expect(s.page.locator('.saved')).toHaveText('Saving…')
  expect(await held()).toBe(true)
  await expect(saving(s)).toBeVisible()
  const end = ended(s)
  await release(s.page)
  await end
  const again = await launch(s.profile)
  await expectFlipped(again)
  await expect(again.page.getByLabel('Flip vertically')).toHaveAttribute('aria-pressed', 'true')
})

test('[DSK-53] a number that is still being typed is saved when the window closes', async ({ app: s, launch }) => {
  await s.start('quad.png')
  await s.saved()
  await s.page.getByLabel('Length (s)').fill('2.5')
  const end = ended(s)
  await cross(s)
  await end
  const again = await launch(s.profile)
  await expect(again.page.getByLabel('Length (s)')).toHaveValue('2.5')
})
