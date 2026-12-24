import { execFileSync } from 'node:child_process'
import { statSync } from 'node:fs'
import { openProject, project, shot } from '../project'
import { test, expect, fixture, type Draft, type Studio } from '../studio'

const raw = (path: string, ...how: string[]) => {
  const bytes = execFileSync('ffmpeg', ['-v', 'error', '-i', path, ...how, 'pipe:1'], { maxBuffer: 64 * 1024 * 1024 })
  return bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer
}
const samples = (path: string) => new Float32Array(raw(path, '-ac', '1', '-ar', '48000', '-f', 'f32le'))
/** Where a beep begins, in milliseconds. */
function beeps(sound: Float32Array) {
  const all: number[] = []
  for (let i = 0; i < sound.length; i++) if (Math.abs(sound[i]) > 0.3) {
    all.push(i / 48)
    // A slow beep lasts 0.2 seconds, and two are at least a second apart.
    i += 24000
  }
  return all
}
/** Where a white frame follows a black one, in milliseconds. */
function flashes(path: string) {
  const light = new Uint8Array(raw(path, '-vf', 'scale=1:1,format=gray', '-f', 'rawvideo'))
  return [...light.keys()].filter((i) => light[i] > 128 && !(light[i - 1] > 128)).map((i) => (i * 1000) / 30)
}
async function mix(s: Studio) {
  await s.click('Export')
  const { path } = await s.download(() => s.click('Save audio as WAV'))
  await s.page.keyboard.press('Escape')
  return path
}
const late = (actual: number[], wanted: number[]) => actual.map((at, i) => +(at - wanted[i]).toFixed(2))
function together(what: string, actual: number[], wanted: number[], by = 0) {
  const off = late(actual, wanted)
  console.log(`${what}: sound after picture in ms ${off.join(' ')}`)
  expect(actual.length, what).toBe(wanted.length)
  for (const one of off) expect.soft(Math.abs(one - by), `${what}: ${off}`).toBeLessThanOrEqual(2)
}
const one = (file: string, more: Draft = {}) => project({ segments: [shot('a', 'clip', 0, 4)], ...more }, file)

for (const file of ['flash 48.mp4', 'flash 44.mp4'])
  test(`[AUD-23] the sound of a video begins with its picture at every speed, with an offset and in a loop, ${file}`, async ({ studio: s }, info) => {
    test.setTimeout(120_000)
    await s.open()
    await openProject(s, info, project({ segments: [
      shot('normal', 'clip', 0, 4), shot('slow', 'clip', 4, 12, { speed: 0.5 }), shot('fast', 'clip', 12, 14, { speed: 2 }),
      shot('offset', 'clip', 14, 17.5, { offset: 0.5 }), shot('loop', 'clip', 17.5, 25.5),
    ] }, file))
    expect((await s.draft()).clips[0].duration).toBe(4)
    const wanted = [1, 3, 6, 10, 12.5, 13.5, 14.5, 16.5, 18.5, 20.5, 22.5, 24.5].map((at) => at * 1000)
    const video = (await s.exportVideo()).path
    await s.page.keyboard.press('Escape')
    const seen = flashes(video)
    for (const [i, at] of wanted.entries()) expect(Math.abs(seen[i] - at)).toBeLessThan(1)
    const wav = beeps(samples(await mix(s))), exported = beeps(samples(video))
    together(file + ' mix', wav, wanted)
    together(file + ' export', exported, seen)
  })

for (const way of ['packets', 'packets without their times', 'file'])
  test(`[AUD-23] the browser's own decoder gives the same place, from the ${way}`, async ({ studio: s, page }, info) => {
    const files = ['flash 48.mp4', 'flash 44.mp4', 'flash cut.mp4']
    await s.open()
    await page.evaluate(([way, ...sizes]) => {
      Reflect.deleteProperty(window, 'AudioDecoder')
      const decode = OfflineAudioContext.prototype.decodeAudioData
      Object.assign(window, { decoded: [] })
      OfflineAudioContext.prototype.decodeAudioData = function (data) {
        const whole = sizes.includes(data.byteLength)
        ;(window as unknown as { decoded: string[] }).decoded.push(whole ? 'file' : 'packets')
        if (way === 'packets without their times' && !whole) {
          // Without its edit list, as for a decoder that does not know it.
          const bytes = new Uint8Array(data), at = bytes.findIndex((_, i) => String.fromCharCode(...bytes.subarray(i, i + 4)) === 'edts')
          bytes.set([102, 114, 101, 101], at)
        }
        return whole === (way === 'file') ? decode.call(this, data) : Promise.reject(new DOMException('', 'EncodingError'))
      }
    }, [way, ...files.map((name) => statSync(fixture(name)).size)] as const)
    for (const file of files) {
      await openProject(s, info, one(file, file === 'flash cut.mp4' ? { segments: [shot('a', 'clip', 0, 3)] } : {}))
      together(`${file} from the ${way}`, beeps(samples(await mix(s))), file === 'flash cut.mp4' ? [500, 2500] : [1000, 3000])
    }
    expect(await page.evaluate(() => (window as unknown as { decoded: string[] }).decoded)).toContain(way.split(' ')[0])
  })

test('[AUD-22][AUD-23] extracted sound and its waveform are in the same place', async ({ studio: s, page }, info) => {
  await s.open()
  await openProject(s, info, one('flash 48.mp4'))
  await s.item('a').click()
  await s.tool('Audio')
  await s.click('Extract to audio clip')
  await expect(s.lane('audio')).toHaveCount(1)
  await s.expectDraft((d) => d.segments[0].mix?.mute, true)
  together('extracted', beeps(samples(await mix(s))), [1000, 3000])
  // Ninety lines for each second, the loud ones where the beep is.
  const loud = () => page.locator('.lane.audio svg path').first().evaluate((el) =>
    [...el.getAttribute('d')!.matchAll(/v([\d.]+)/g)].flatMap(([, height], i) => (Number(height) > 10 ? [i] : [])).filter((at, i, all) => at !== all[i - 1] + 1))
  await expect.poll(loud).toEqual([90, 270])
})

test('[AUD-23] sound that starts at 0 or later stays where it is', async ({ studio: s }, info) => {
  await s.open()
  for (const [file, by] of [['flash pcm.mov', 0], ['flash late.mp4', 500], ['flash opus.webm', 0], ['flash cut.mp4', 0]] as const) {
    const cut = file === 'flash cut.mp4'
    await openProject(s, info, one(file, cut ? { segments: [shot('a', 'clip', 0, 3)] } : {}))
    together(file, beeps(samples(await mix(s))), cut ? [500, 2500] : [1000, 3000], by)
  }
})
