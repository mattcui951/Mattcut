// Use real browser file handles in an isolated origin-private filesystem.
// Only the native picker interaction is substituted.
const { chromium } = require('playwright')
const { resolve } = require('node:path')
const assert = require('node:assert/strict')
const url = process.argv[2] || 'http://127.0.0.1:5174/mattcut/'
async function test() {
  const b = await chromium.launch({ channel: 'chrome' }),
    p = await b.newPage({ viewport: { width: 1440, height: 900 } })
  p.setDefaultTimeout(10000)
  const press = (name) => p.getByRole('button', { name, exact: true }).click()
  const saved = () => p.getByText('Saved locally', { exact: true }).waitFor()
  p.on('pageerror', (e) => console.log(e.message))
  try {
    await p.addInitScript(() => {
      window.showOpenFilePicker = async () => {
        const root = await navigator.storage.getDirectory()
        return [await root.getFileHandle('scene.jpg')]
      }
      window.showDirectoryPicker = async () => {
        const root = await navigator.storage.getDirectory()
        return root.getDirectoryHandle('new-folder')
      }
    })
    await p.goto(url)
    await p.locator('.filmstrip').first().waitFor()
    await p.evaluate(async () => {
      const root = await navigator.storage.getDirectory()
      const bytes = await (await fetch('/mattcut/demo/1.jpg')).arrayBuffer()
      for (const directory of [root, await root.getDirectoryHandle('new-folder', { create: true })]) {
        const handle = await directory.getFileHandle('scene.jpg', { create: true })
        const writer = await handle.createWritable()
        await writer.write(bytes)
        await writer.close()
      }
    })
    await press('Projects')
    await press('New project')
    await p.locator('.linked-media summary').click()
    await press('Link files')
    await p.locator('.filmstrip').waitFor()
    await saved()
    await p.locator('.sequence-trigger').click()
    await press('New timeline')
    await press('Create timeline')
    assert.equal(await p.locator('.filmstrip').count(), 0)
    await p.locator('.thumbnail').first().click()
    await p.locator('.filmstrip').waitFor()
    await p.locator('.filmstrip').click()
    await p.keyboard.press('b')
    assert.equal(await p.locator('.filmstrip').count(), 2)
    await saved()
    await p.evaluate(async () => {
      const dir = await navigator.storage.getDirectory()
      await dir.removeEntry('scene.jpg')
    })
    await p.reload()
    await p.locator('.unavailable').first().waitFor()
    await press('Relink folder')
    await press('Relink selected files')
    await p.locator('.unavailable').waitFor({ state: 'hidden' })
    assert.equal(await p.locator('.filmstrip').count(), 2)
    await saved()
    await p.reload()
    await p.locator('.filmstrip').nth(1).waitFor()
    assert.equal(await p.locator('.unavailable').count(), 0)
    await p.locator('.sequence-trigger').click()
    await p.locator('.sequence-options button').first().click()
    assert.equal(await p.locator('.filmstrip').count(), 1)
    assert.equal(await p.locator('.unavailable').count(), 0)
    console.log(
      'Two timelines with independent cuts, linked file restore, missing source and folder recovery passed',
    )
  } catch (e) {
    console.log((await p.locator('body').innerText()).slice(0, 470))
    await p.screenshot({ path: resolve(__dirname, '../../.audit/link-fail.png') })
    throw e
  } finally {
    await b.close()
  }
}
test().catch((e) => {
  console.error(e)
  process.exitCode = 1
})
