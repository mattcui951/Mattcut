// Use the same two isolated English recordings as the speech and dialogue tests.
const { chromium } = require('playwright')
const assert = require('node:assert/strict')
const { execFileSync } = require('node:child_process')
const { resolve } = require('node:path')
const fs = require('node:fs')
const file = (name) => resolve(__dirname, '../../.audit', name)
const url = process.argv[2] || 'http://127.0.0.1:8831/mattcut/'

async function test() {
  const tracks = ['mic-test.wav', 'other-voice.wav'].map(file)
  const stereo = file('overlap-test.wav')
  execFileSync('ffmpeg', [
    '-v', 'error', '-y', '-i', tracks[0], '-i', tracks[1], '-filter_complex',
    '[0:a]apad=whole_dur=7[a];[1:a]adelay=1000:all=1,apad=whole_dur=7[b];[a][b]join=inputs=2:channel_layout=stereo[out]',
    '-map', '[out]', stereo,
  ])
  const b = await chromium.launch({ channel: 'chrome' })
  const p = await b.newPage({ viewport: { width: 1390, height: 880 }, acceptDownloads: true })
  const unexpected = []
  p.on('pageerror', (e) => unexpected.push(e.message))
  p.context().on('request', (r) => {
    if (/^https?:/.test(r.url()) && (r.method() !== 'GET' || new URL(r.url()).origin !== new URL(url).origin))
      unexpected.push([r.method(), r.url().slice(0, 110)])
  })
  const click = (name) => p.getByRole('button', { name, exact: true }).click()
  try {
    await p.goto(url)
    await p.locator('.filmstrip').first().waitFor()
    for (const mode of ['tracks', 'stereo']) {
      if (mode === 'stereo') await p.context().setOffline(true)
      await click('Projects')
      await click('New project')
      await p.getByLabel('Import footage and music').setInputFiles(resolve(__dirname, '../public/demo/1.jpg'))
      await p.locator('.filmstrip').first().waitFor()
      await click('Audio')
      await p.getByLabel('Add audio tracks').setInputFiles(mode === 'tracks' ? tracks : stereo)
      await p.locator('.lane.audio').first().waitFor()
      await click('Text')
      await click('Auto captions')
      assert.equal(await p.getByLabel('Caption model').inputValue(), 'base')
      await p.getByLabel('Speaker recording').selectOption(mode)
      await p.screenshot({ path: file('overlap-' + mode + '.png') })
      await click('Generate captions')
      await p.waitForFunction(
        () => !document.querySelector('dialog.speech-modal[open]') || document.querySelector('.speech-error'),
        null, { timeout: 180000 },
      )
      if (await p.locator('.speech-error').count()) throw Error(await p.locator('.speech-error').innerText())
      const lines = await p.locator('.title-list button').allTextContents()
      console.log(mode, lines)
      assert.equal(lines.length, 4)
      const download = p.waitForEvent('download')
      await click('Export SRT')
      const srt = fs.readFileSync(await (await download).path(), 'utf8')
      assert.match(srt, /Speaker 1: The train leaves at (9|nine)/i)
      assert.match(srt, /Speaker 1: Please bring your ticket to the station/i)
      assert.match(srt, /Speaker 2: Welcome to the garden/i)
      assert.match(srt, /Speaker 2: The flowers are beautiful today/i)
      const times = Array.from(srt.matchAll(/(\d\d:\d\d:\d\d,\d+) --> (\d\d:\d\d:\d\d,\d+)/g))
      assert.equal(times.length, 4)
      assert.ok(times[1][1] < times[0][2])
      await click('Manage captions (4)')
      await p.getByLabel('Review captions').selectOption('overlaps')
      assert.ok((await p.locator('.batch-list label').count()) >= 2)
      await p.locator('dialog.batch [title="Done"]').click()
    }
    assert.deepEqual(unexpected, [])
    console.log('Overlapping tracks and offline split stereo kept both voices, labels and SRT times.')
  } catch (error) {
    console.log((await p.locator('body').innerText()).slice(-750))
    await p.screenshot({ path: file('overlap-error.png') })
    throw error
  } finally {
    await b.close()
  }
}
test().catch((error) => {
  console.error(error)
  process.exitCode = 1
})
