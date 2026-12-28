import { execFileSync } from 'node:child_process'
import { test, expect } from '../studio'

/**
 * Twenty files of `first` + 3 i pictures, imported in order into an empty project and exported. The first picture of each is
 * red or magenta in turn, all later ones green, so that the frame of a cut tells which file it shows. Added up, the lengths
 * of these two sets gave starts a hair late: 5 of the 19 cuts at 25 fps and 1 at 30 fps showed the file before once more.
 */
for (const { fps, first } of [{ fps: 25, first: 31 }, { fps: 30, first: 30 }])
  test(`twenty imported files at ${fps} fps: every cut shows the first picture of the next one`, async ({ studio: s, page }, info) => {
    test.setTimeout(120_000)
    const counts = Array.from({ length: 20 }, (_, i) => first + 3 * i)
    const files = counts.map((frames, i) => {
      const path = info.outputPath(`${String(i).padStart(2, '0')}.mp4`)
      const source = (color: string) => ['-f', 'lavfi', '-i', `color=c=${color}:s=320x180:r=${fps}`]
      execFileSync('ffmpeg', ['-v', 'error', '-y', ...source(i % 2 ? '0xff00ff' : 'red'), ...source('0x00ff00'),
        '-filter_complex', `[0]trim=end_frame=1[x];[1]trim=end_frame=${frames - 1}[y];[x][y]concat=n=2`, '-r', String(fps),
        '-pix_fmt', 'yuv420p', '-c:v', 'libx264', '-crf', '12', '-bf', '0', '-video_track_timescale', '30000', path])
      return path
    })
    await s.start()
    await s.click('Projects')
    await page.getByLabel('Timeline frame rate').selectOption(String(fps))
    await page.keyboard.press('Escape')
    await page.getByLabel('Import footage and music').setInputFiles(files)
    await s.idle()
    await s.expectDraft((d) => [d.fps ?? 30, d.segments.length], [fps, 20])

    const { path } = await s.exportVideo()
    const raw = execFileSync('ffmpeg', ['-v', 'error', '-i', path, '-vf', 'crop=16:16,scale=1:1,format=rgb24', '-fps_mode', 'passthrough', '-f', 'rawvideo', 'pipe:1'], { maxBuffer: 1e8 })
    const seen = Array.from({ length: raw.length / 3 }, (_, i) => {
      const [r, g, b] = raw.subarray(i * 3, i * 3 + 3)
      return g > 180 && r < 90 ? 'green' : b > 180 ? 'magenta' : 'red'
    })
    // An end stored a hair late gives one more picture at the very end, which is not what this test is about.
    expect(seen.length).toBeGreaterThanOrEqual(counts.reduce((sum, one) => sum + one))
    let at = 0
    const wrong = counts.flatMap((frames, i) => {
      const cut = at
      at += frames
      const shown = seen.slice(cut, cut + 2).join()
      return shown === `${i % 2 ? 'magenta' : 'red'},green` ? [] : [`cut ${i}: ${shown}`]
    })
    expect(wrong, 'cuts that do not show the first picture of the next file on their frame').toEqual([])
  })
