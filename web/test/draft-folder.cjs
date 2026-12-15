const { chromium } = require('playwright')
const assert = require('node:assert/strict')
const { resolve } = require('node:path')
const { setTimeout: delay } = require('node:timers/promises')

const address = process.argv[2] || 'http://127.0.0.1:5174/mattcut/'

async function waitForDraft(page, name) {
  const deadline = Date.now() + 12000
  while (Date.now() < deadline) {
    const result = await page.evaluate(async (expected) => {
      const root = await navigator.storage.getDirectory()
      const directory = await root.getDirectoryHandle('Drafts QA', { create: true })
      for await (const item of directory.values()) {
        if (item.kind !== 'file' || !item.name.endsWith('.mattcut')) continue
        try {
          const file = await item.getFile()
          const header = await file.slice(0, 12).arrayBuffer()
          if (header.byteLength < 12) continue
          const length = new DataView(header).getUint32(8)
          const manifest = JSON.parse(await file.slice(12, 12 + length).text())
          if (manifest.scene.name === expected) return { filename: file.name, manifest }
        } catch (error) {
          if (!['NotReadableError', 'NotFoundError'].includes(error.name)) throw error
        }
      }
      return null
    }, name)
    if (result) return result
    await delay(75)
  }
  throw Error(`Draft folder did not contain "${name}".`)
}

async function test() {
  const browser = await chromium.launch({ channel: 'chrome', headless: true })
  const context = await browser.newContext({ viewport: { width: 1440, height: 900 } })
  const page = await context.newPage()
  page.setDefaultTimeout(10000)
  const errors = []
  page.on('pageerror', (error) => errors.push(error.message))
  const button = (name) => page.getByRole('button', { name, exact: true })
  const projectName = page.getByRole('textbox', { name: 'Project name' })

  try {
    await context.addInitScript(() => {
      let permitted = false
      window.showDirectoryPicker = async () => {
        permitted = true
        const root = await navigator.storage.getDirectory()
        return root.getDirectoryHandle('Drafts QA', { create: true })
      }
      FileSystemDirectoryHandle.prototype.queryPermission = async () => permitted ? 'granted' : 'prompt'
      FileSystemDirectoryHandle.prototype.requestPermission = async () => {
        permitted = true
        return 'granted'
      }
    })
    await page.goto(address, { waitUntil: 'networkidle' })
    await page.locator('.wait').waitFor({ state: 'hidden' })
    await button('Projects').click()
    await button('Choose drafts folder').click()
    await waitForDraft(page, 'Teton Sunrise')
    await button('New project').click()
    await page.getByLabel('Import footage and music').setInputFiles(resolve(__dirname, '../public/demo/2.jpg'))
    await page.locator('.filmstrip').first().waitFor()
    await button('Projects').click()
    await projectName.fill('Draft with a photo')
    const created = await waitForDraft(page, 'Draft with a photo')
    assert.equal(created.manifest.scene.segments.length, 1)
    assert.equal(created.manifest.clips.length, 1)
    assert.equal(created.manifest.files[0].name, '2.jpg')

    await projectName.fill('Edited just before switch')
    await button('New project').click()
    const edited = await waitForDraft(page, 'Edited just before switch')
    const next = await waitForDraft(page, 'Untitled edit')
    assert.equal(edited.filename, created.filename)
    assert.notEqual(next.filename, created.filename)

    await page.reload({ waitUntil: 'networkidle' })
    await page.locator('.wait').waitFor({ state: 'hidden' })
    await button('Projects').click()
    await page.getByText('Access needed', { exact: true }).waitFor()
    await button('Reconnect').click()
    await page.getByText('Connected', { exact: true }).waitFor()
    await page.getByText('Draft saved to folder.', { exact: true }).waitFor()
    const second = await context.newPage()
    await second.goto(address)
    await second.locator('.wait').waitFor({state:'hidden'})
    await second.getByRole('button',{name:'Projects',exact:true}).click()
    await second.getByRole('button',{name:'Reconnect'}).click()
    await second.getByText('Draft saved to folder.',{exact:true}).waitFor()
    await button('Stop folder saves').click()
    await button('Choose drafts folder').waitFor()
    await second.getByRole('button',{name:'Choose drafts folder'}).waitFor({timeout:2500})
    await second.close()
    const bytes = await page.evaluate(async (name) => {
      const root = await navigator.storage.getDirectory()
      const directory = await root.getDirectoryHandle('Drafts QA')
      const file = await (await directory.getFileHandle(name)).getFile()
      return Array.from(new Uint8Array(await file.arrayBuffer()))
    }, edited.filename)
    await page.getByLabel('Open MattCut project').setInputFiles({
      name: edited.filename, mimeType: 'application/octet-stream', buffer: Buffer.from(bytes),
    })
    await page.locator('.wait').waitFor({ state: 'hidden' })
    const notice = await page.locator('.notice').allTextContents()
    assert.ok(!notice.length, notice.join('\n'))
    await page.getByRole('dialog', { name: 'Projects' }).waitFor({ state: 'hidden' })
    await button('Edited just before switch').waitFor()
    await page.locator('.filmstrip').first().waitFor()
    assert.equal(await page.locator('.filmstrip').count(), 1)
    const persisted = await page.evaluate(async () => {
      const request = indexedDB.open('mattcut-draft-folder', 1)
      return new Promise((resolve, reject) => {
        request.onerror = () => reject(request.error)
        request.onsuccess = () => {
          const entry = request.result.transaction('settings').objectStore('settings').get('folder')
          entry.onsuccess = () => resolve(entry.result !== undefined)
          entry.onerror = () => reject(entry.error)
        }
      })
    })
    assert.equal(persisted, false)
    await delay(850)
    const copies = await page.evaluate(async () => {
      const root = await navigator.storage.getDirectory()
      const directory = await root.getDirectoryHandle('Drafts QA')
      const names = []
      for await (const [name] of directory.entries()) names.push(name)
      return names
    })
    assert.equal(copies.length, 3, 'Reopening a copy after stopping did not create a new mirror')
    assert.deepEqual(errors, [])
    console.log('Draft folder persisted, coalesced edits across a project switch, reconnected, stopped, and reopened the portable timeline.')
  } finally {
    await browser.close()
  }
}

test().catch((error) => {
  console.error(error)
  process.exitCode = 1
})
