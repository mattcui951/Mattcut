import { test, expect, fixture, type Draft, type Studio } from '../studio'

const dialog = (s: Studio) => s.dialog('Some files could not be added')
const lines = (s: Studio) => dialog(s).getByRole('listitem')
const unplayable = (name: string, codec: string) => `${name} uses ${codec}, which MattCut cannot play here. Convert it to MP4 with H.264.`
const unreadable = (name: string, format: string) => `${name} is in a format that MattCut cannot play here. Convert it to ${format}.`
const close = (s: Studio) => dialog(s).getByTitle('Close').click()

test('[IMP-01] every file that cannot be added is named with its reason, and the others are added', async ({ studio: s, page }) => {
  await s.start()
  await s.import(
    'mpeg2.mp4', 'mpeg2.mov', 'mpeg2.mkv', 'mpeg4.mp4', 'mpeg4.mkv', 'motion.mp4', 'motion.mov', 'prores.mov', 'dnxhd.mov', 'old.mov',
    'corrupt.mp4', 'notes.xyz', 'sound only.mp4', 'empty.mp4', 'cut short.mp4', 'broken.png', 'stream.ts', 'cut short.ts', 'quad.png', 'clip.mp4',
  )
  await expect(lines(s)).toHaveText([
    unplayable('mpeg2.mp4', 'MPEG-2'), unplayable('mpeg2.mov', 'MPEG-2'), unplayable('mpeg2.mkv', 'MPEG-2'),
    unplayable('mpeg4.mp4', 'MPEG-4 Part 2'), unplayable('mpeg4.mkv', 'MPEG-4 Part 2'), unplayable('motion.mp4', 'Motion JPEG'), unplayable('motion.mov', 'Motion JPEG'),
    unplayable('prores.mov', 'ProRes'), unplayable('dnxhd.mov', 'DNxHD'), unplayable('old.mov', 'cvid'),
    'corrupt.mp4 is not a video, picture or sound file that MattCut can read.', 'notes.xyz is not a video, picture or sound file that MattCut can read.',
    'sound only.mp4 has no video. Add it as sound in Audio.', 'empty.mp4 is empty.', 'cut short.mp4 is damaged or incomplete.', 'broken.png is damaged or incomplete.',
    unreadable('stream.ts', 'MP4 with H.264'), 'cut short.ts is damaged or incomplete.',
  ])
  await s.expectDraft((d) => d.clips.map((clip: Draft) => clip.name), ['quad.png', 'clip.mp4'])
  // It stays until it is closed.
  await page.waitForTimeout(5500)
  await expect(dialog(s)).toBeVisible()
  await page.keyboard.press('Escape')
  await expect(dialog(s)).toBeHidden()
  await expect(s.shots).toHaveCount(2)
})

test('[IMP-02] a video whose sound cannot be decoded is added without it and says so', async ({ studio: s }) => {
  await s.start()
  await s.import('ac3.mp4')
  await expect(lines(s)).toHaveText(['ac3.mp4 was added without sound, because its sound uses ac3.'])
  await close(s)
  await expect(s.shots).toHaveCount(1)
  await s.import('silent.mp4', 'clip.mp4')
  await expect(s.shots).toHaveCount(3)
  await expect(dialog(s)).toHaveCount(0)
})

test('[IMP-01] dropping, relinking, adding sound and music, and replacing in a template give the same reasons', async ({ studio: s, page }) => {
  await s.start('quad.png')
  await test.step('drop', async () => {
    const data = await page.evaluateHandle(() => {
      const data = new DataTransfer()
      data.items.add(new File([], 'nothing.mov', { type: 'video/quicktime' }))
      return data
    })
    await page.locator('.app').dispatchEvent('drop', { dataTransfer: data })
    await expect(lines(s)).toHaveText(['nothing.mov is empty.'])
    await close(s)
  })
  await test.step('relink', async () => {
    const [chooser] = await Promise.all([page.waitForEvent('filechooser'), page.getByTitle(/^Relink/).first().click()])
    await chooser.setFiles(fixture('mpeg2.mp4'))
    await expect(lines(s)).toHaveText([unplayable('mpeg2.mp4', 'MPEG-2')])
    await close(s)
    await s.expectDraft((d) => d.clips.map((clip: Draft) => clip.name), ['quad.png'])
  })
  await test.step('music', async () => {
    await s.import('lossless.m4a')
    await expect(lines(s)).toHaveText(['lossless.m4a uses alac, which MattCut cannot play here. Convert it to WAV or MP3.'])
    await close(s)
  })
  await test.step('sound', async () => {
    await s.tool('Audio')
    await page.getByLabel('Add audio tracks').setInputFiles([fixture('corrupt.mp4'), fixture('silent.mp4'), fixture('tone.wav'), fixture('empty.mp4')])
    await expect(lines(s)).toHaveText(['corrupt.mp4 is not a video, picture or sound file that MattCut can read.', 'silent.mp4 has no sound.', 'empty.mp4 is empty.'])
    await close(s)
    await expect(s.lane('audio')).toHaveCount(1)
  })
  await test.step('template', async () => {
    await s.click('Projects')
    await s.click('Use template')
    await s.idle()
    const [chooser] = await Promise.all([page.waitForEvent('filechooser'), page.locator('.template-slots').getByRole('button', { name: /^Replace/ }).first().click()])
    await chooser.setFiles(fixture('prores.mov'))
    await expect(lines(s)).toHaveText([unplayable('prores.mov', 'ProRes')])
  })
})

test('[IMP-01] a sound file with a known codec that cannot be opened is named with its format', async ({ studio: s, page }) => {
  await s.start('quad.png')
  await page.evaluate(() => {
    OfflineAudioContext.prototype.decodeAudioData = () => Promise.reject(new DOMException('', 'EncodingError'))
    AudioDecoder.prototype.decode = () => { throw new DOMException('', 'EncodingError') }
  })
  await s.tool('Audio')
  await page.getByLabel('Add audio tracks').setInputFiles(fixture('sound.ts'))
  await expect(lines(s)).toHaveText([unreadable('sound.ts', 'WAV or MP3')])
})

test('[IMP-01] linked files give the same reasons', async ({ studio: s, page }) => {
  await page.addInitScript(() => {
    Object.assign(window, { showOpenFilePicker: async () => {
      const root = await navigator.storage.getDirectory()
      return Promise.all(['notes.mp4', 'none.mp4'].map(async (name) => {
        const handle = await root.getFileHandle(name, { create: true })
        if (name === 'notes.mp4') { const out = await handle.createWritable(); await out.write('some text'); await out.close() }
        return handle
      }))
    } })
  })
  await s.start('quad.png')
  await page.getByText('Linked media').click()
  await s.click('Link files')
  await expect(lines(s)).toHaveText(['notes.mp4 is not a video, picture or sound file that MattCut can read.', 'none.mp4 is empty.'])
})
