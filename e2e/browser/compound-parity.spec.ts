import { test as base, expect } from '@playwright/test'
import { devServer } from '../dev-server'

const test = base.extend<object, { source: string }>({
  source: [async ({}, use) => {
    const server = await devServer()
    await use(server.url)
    await server.close()
  }, { scope: 'worker' }],
})
type Difference = { mean: number; far: number; frame: number }

/** Draws every frame of a project directly, with a part of it as a compound clip, and with a compound inside that. */
for (const [ratio, width, height] of [['16:9', 1280, 720], ['9:16', 720, 1280]] as const)
  test(`[CMP-03] the picture stays the same as a compound clip and as two of them inside each other, at ${width}x${height}`, async ({ page, source }) => {
    test.setTimeout(180_000)
    await page.goto(source + 'mark.svg')
    const worst = await page.evaluate(async ([base, ratio, width, height]) => {
      const load = (name: string) => import(/* @vite-ignore */ base + 'src/' + name)
      const [{ Compositor }, { Composition }, { makeCompound }, { blank }, { timed }] =
        await Promise.all(['compositor.ts', 'render-composition.ts', 'compounds.ts', 'project.ts', 'editing.ts'].map(load))
      const sources: Record<string, HTMLImageElement> = {}
      for (const [id, name] of [['one', '1.jpg'], ['two', '2.jpg'], ['three', '3.jpg']]) {
        const image = new Image()
        image.src = base + 'demo/' + name
        await image.decode()
        sources[id] = image
      }
      const disc = new OffscreenCanvas(400, 300), brush = disc.getContext('2d')!
      const fade = brush.createLinearGradient(0, 0, 400, 0)
      fade.addColorStop(0, '#ff3020')
      fade.addColorStop(1, 'rgba(32, 80, 255, 0.2)')
      brush.fillStyle = fade
      brush.arc(200, 150, 130, 0, Math.PI * 2)
      brush.fill()
      sources.disc = new Image()
      sources.disc.src = URL.createObjectURL(await disc.convertToBlob())
      await sources.disc.decode()

      const shot = (id: string, clipId: string, start: number, end: number, more = {}) => ({ id, clipId, start, end, offset: 0, locked: false, ...more })
      const text = (id: string, kind: string, start: number, end: number, more = {}) => ({ id, kind, text: id, start, end, track: kind, ...more })
      const project = timed({
        ...blank(), ratio, transition: 'dissolve', background: '#205880',
        clips: Object.entries(sources).map(([id, { naturalWidth, naturalHeight }]) =>
          ({ id, kind: 'image', name: id, duration: 5, url: '', thumb: '', width: naturalWidth, height: naturalHeight })),
        tracks: [['main', 'main'], ['o1', 'overlay'], ['o2', 'overlay'], ['caption', 'caption'], ['title', 'title']].map(([id, kind]) => ({ id, kind })),
        segments: [
          shot('before', 'one', 0, 1),
          shot('a', 'two', 1, 1.3, { visual: { filter: 'warm', filterStrength: 0.6 } }),
          shot('b', 'three', 1.3, 2.5, { transition: 'wipe-left', transitionDuration: 0.6, visualKeyframes: [{ time: 0, scaleX: 1, scaleY: 1 }, { time: 1, scaleX: 1.4, scaleY: 1.4, x: 0.1 }] }),
          shot('c', 'one', 2.5, 3.5, { transition: 'dip', transitionDuration: 0.6, visual: { fit: 'fit', scale: 0.8, rotation: 7 } }),
          shot('d', 'two', 3.5, 4.5, { transition: 'dissolve', transitionDuration: 0.6, visual: { cropLeft: 0.2, cropTop: 0.1, fit: 'fit', opacity: 0.8 } }),
          shot('e', 'three', 4.5, 5.5, { transition: 'flash', transitionDuration: 0.4 }),
          shot('f', 'one', 5.5, 5.8),
          shot('after', 'two', 5.8, 7, { transition: 'wipe-right', transitionDuration: 0.6 }),
        ],
        overlays: [
          shot('blend', 'disc', 2, 2.6, { track: 'o1', visual: { fit: 'fit', scale: 0.5, x: -0.2, blendMode: 'multiply' } }),
          shot('png', 'disc', 2.8, 5, { track: 'o1', visual: { fit: 'fit', scale: 0.6, rotation: 17, opacity: 0.7 } }),
          shot('small', 'one', 1.2, 4.8, { track: 'o2', visual: { fit: 'fit', scale: 0.25, x: 0.3, y: -0.3, mirrorX: true }, visualKeyframes: [{ time: 0, opacity: 0 }, { time: 0.5, opacity: 1 }] }),
        ],
        texts: [
          text('Day one 第一天', 'title', 1.5, 4, { effect: 'shadow', rotation: 5, opacity: 70, position: 'top' }), text('第二天 Hello', 'caption', 2, 5.6, { speaker: 'Mia' }),
          text('Over the cut', 'title', 4.2, 6.5, { outlineEnabled: true, position: 'top' }),
        ],
      })
      const all = ['a', 'b', 'c', 'd', 'e', 'f', 'blend', 'png', 'small', 'Day one 第一天', '第二天 Hello']
      const once = makeCompound(project, all).project
      const inner = makeCompound(project, ['b', 'c', 'blend'])
      const twice = makeCompound(inner.project, [inner.id, ...all.filter((id) => !['b', 'c', 'blend'].includes(id))]).project
      const surfaces = [project, once, twice].map((scene) => {
        const canvas = new OffscreenCanvas(width, height)
        return { canvas, compositor: new Compositor(canvas), composition: new Composition(scene) }
      })
      const pixels = (canvas: OffscreenCanvas) => {
        const copy = new OffscreenCanvas(width, height).getContext('2d', { willReadFrequently: true })!
        copy.drawImage(canvas, 0, 0)
        return copy.getImageData(0, 0, width, height).data
      }
      const worst = [{ mean: 0, far: 0, frame: 0 }, { mean: 0, far: 0, frame: 0 }]
      for (let frame = 0; frame < 210; frame += 3) {
        const [direct, ...others] = surfaces.map(({ canvas, compositor, composition }) => {
          const picture = (layer?: { clip: { id: string } }) => layer && sources[layer.clip.id]
          const now = composition.frame(frame / 30)
          compositor.paint(now, picture(now.current), picture(now.previous), now.overlays.map(picture), picture)
          return pixels(canvas)
        })
        others.forEach((other, level) => {
          const sums = [0, 0, 0]
          let far = 0
          for (let i = 0; i < other.length; i += 4) {
            let most = 0
            for (let channel = 0; channel < 3; channel++) {
              const difference = Math.abs(other[i + channel] - direct[i + channel])
              sums[channel] += difference
              most = Math.max(most, difference)
            }
            if (most > 16) far++
          }
          worst[level].mean = Math.max(worst[level].mean, Math.max(...sums) / (width * height))
          far /= width * height
          if (far > worst[level].far) Object.assign(worst[level], { far, frame })
        })
      }
      return worst
    }, [source, ratio, width, height] as const) as Difference[]
    console.log(`${width}x${height}: ` + worst.map(({ mean, far, frame }, i) => `${i + 1} deep mean ${mean.toFixed(3)}, ${(far * 100).toFixed(3)}% far at frame ${frame}`).join(' | '))
    for (const { mean, far } of worst) {
      // The limits of the parity tests of the compositor.
      expect(mean).toBeLessThanOrEqual(2)
      expect(far).toBeLessThanOrEqual(0.01)
    }
  })

test('[CMP-03] a title inside takes part in the transition of the compound clip, together with the shot', async ({ page, source }) => {
  await page.goto(source + 'mark.svg')
  const levels = await page.evaluate(async (base) => {
    const load = (name: string) => import(/* @vite-ignore */ base + 'src/' + name)
    const [{ Compositor }, { Composition }, { makeCompound }, { blank }, { timed }] =
      await Promise.all(['compositor.ts', 'render-composition.ts', 'compounds.ts', 'project.ts', 'editing.ts'].map(load))
    const black = new OffscreenCanvas(16, 9)
    black.getContext('2d')!.fillRect(0, 0, 16, 9)
    const project = timed({
      ...blank(), clips: [{ id: 'black', kind: 'image', name: 'black', duration: 5, url: '', thumb: '', width: 16, height: 9 }],
      tracks: [{ id: 'main', kind: 'main' }, { id: 't', kind: 'title' }],
      segments: [
        { id: 'a', clipId: 'black', start: 0, end: 1, offset: 0, locked: false },
        { id: 'b', clipId: 'black', start: 1, end: 3, offset: 0, locked: false, transition: 'dissolve', transitionDuration: 1 },
      ],
      texts: [{ id: 'title', kind: 'title', text: 'MMMM', start: 1, end: 3, track: 't', size: 20, color: '#ffffff', backplate: false }],
    })
    const canvas = new OffscreenCanvas(640, 360), compositor = new Compositor(canvas)
    const brightest = (scene: unknown, time: number) => {
      compositor.paint(new Composition(scene).frame(time), black, black, [], () => black)
      const copy = new OffscreenCanvas(640, 360).getContext('2d')!
      copy.drawImage(canvas, 0, 0)
      return copy.getImageData(0, 0, 640, 360).data.reduce((most, value, i) => (i % 4 === 3 ? most : Math.max(most, value)), 0)
    }
    const compound = makeCompound(project, ['b', 'title']).project
    return [project, compound].map((scene) => [1.0001, 1.5, 2.5].map((time) => brightest(scene, time)))
  }, source)
  expect(levels[0]).toEqual([255, 255, 255])
  expect(levels[1][0]).toBeLessThan(3)
  expect(Math.abs(levels[1][1] - 128)).toBeLessThan(3)
  expect(levels[1][2]).toBe(255)
})

test('[CMP-04] the sound stays within one 16-bit step as a compound clip, also between samples and two levels deep', async ({ page, source }) => {
  await page.goto(source + 'mark.svg')
  const steps = await page.evaluate(async (base) => {
    const load = (name: string) => import(/* @vite-ignore */ base + 'src/' + name)
    const [{ mixdown, encodeWav }, { makeCompound }, { blank }, { timed }] = await Promise.all(['audio.ts', 'compounds.ts', 'project.ts', 'editing.ts'].map(load))
    const tone = (frequency: number, seconds: number) => {
      const buffer = new AudioBuffer({ length: seconds * 48000, sampleRate: 48000, numberOfChannels: 2 })
      for (const channel of [0, 1]) buffer.copyToChannel(Float32Array.from({ length: buffer.length }, (_, i) => 0.3 * Math.sin((2 * Math.PI * frequency * (1 + channel) * i) / 48000)), channel)
      return new File([encodeWav(buffer)], frequency + '.wav')
    }
    const files = [tone(440, 3), tone(1000, 4)]
    const sound = (id: string, file: File, start: number, end: number, more = {}) => ({ id, name: id, file, start, end, offset: 0, track: id, ...more })
    const results: Record<string, number> = {}
    for (const [name, shift] of [['on samples', 0], ['between samples', 0.12345]] as const) {
      const project = timed({
        ...blank(), magnet: false, clips: [{ id: 'photo', kind: 'image', name: 'photo', duration: 5, url: '', thumb: '', width: 16, height: 9 }],
        tracks: [{ id: 'main', kind: 'main' }, ...['x', 'y', 'z', 'quiet'].map((id) => ({ id, kind: 'audio', ...(id === 'quiet' && { muted: true }) }))],
        segments: [{ id: 'a', clipId: 'photo', start: 1 + shift, end: 8 + shift, offset: 0, locked: false }],
        audio: [
          sound('x', files[0], 1.5 + shift, 4.2 + shift, { offset: 0.2, mix: { volume: 0.8, fadeIn: 0.5, fadeOut: 0.4 } }),
          sound('y', files[1], 2 + shift, 5 + shift * 2, { speed: 1.25, offset: 0.1 }),
          sound('z', files[1], 5 + shift, 7 + shift, { mix: { volume: 1.6 } }), sound('quiet', files[0], 1 + shift, 3 + shift),
        ],
      })
      const once = makeCompound(project, ['a', 'x', 'y', 'z', 'quiet']).project
      const inner = makeCompound(project, ['a', 'x', 'y'])
      const twice = makeCompound(inner.project, [inner.id, 'z', 'quiet']).project
      const [direct, ...others] = await Promise.all([project, once, twice].map((one) => mixdown(one)))
      others.forEach((other, level) => {
        let most = 0
        for (const channel of [0, 1]) {
          const a = direct.getChannelData(channel), b = other.getChannelData(channel)
          for (let i = 0; i < Math.max(a.length, b.length); i++) most = Math.max(most, Math.abs((a[i] ?? 0) - (b[i] ?? 0)))
        }
        results[`${name}, ${level + 1} deep`] = most * 32768
      })
    }
    return results
  }, source)
  console.log('16-bit steps', steps)
  for (const [name, step] of Object.entries(steps)) expect(step, name).toBeLessThanOrEqual(1)
})

test('[ANG-06] the sound of a multicamera clip runs on over the cuts between angles, sample by sample', async ({ page, source }) => {
  await page.goto(source + 'mark.svg')
  const steps = await page.evaluate(async (base) => {
    const load = (name: string) => import(/* @vite-ignore */ base + 'src/' + name)
    const [{ mixdown, encodeWav }, { makeMulticam }, { applySwitches, angleList }, { blank }, { timed }] =
      await Promise.all(['audio.ts', 'compounds.ts', 'angles.ts', 'project.ts', 'editing.ts'].map(load))
    const buffer = new AudioBuffer({ length: 8 * 48000, sampleRate: 48000, numberOfChannels: 2 })
    // Noise shows a jump of a single sample at any place.
    let seed = 1
    for (const channel of [0, 1]) buffer.copyToChannel(Float32Array.from({ length: buffer.length }, () => ((seed = (seed * 48271) % 2147483647) / 2147483647 - 0.5) * 0.6), channel)
    const file = new File([encodeWav(buffer)], 'noise.wav')
    const results: Record<string, number> = {}
    for (const fps of [24, 25, 30, 60])
      for (const [name, start, lag, volume] of [['on samples', 1, 0.5, 1], ['between samples', 1.0123456, 0.1234567, 0.7]] as const) {
        const clip = (id: string) => ({ id, kind: 'video', name: id, duration: 8, url: '', thumb: '', width: 16, height: 9, file })
        const p = timed({
          ...blank(), fps, magnet: false, clips: ['a', 'b'].map(clip), tracks: [{ id: 'main', kind: 'main' }, { id: 'x', kind: 'overlay' }],
          segments: [{ id: '1', clipId: 'a', start, end: start + 6, offset: 1, locked: false, mix: { volume, fadeIn: 0.5, fadeOut: 0.5 } }],
          overlays: [{ id: '2', clipId: 'b', start, end: start + 6, offset: 0, locked: false, track: 'x' }],
        })
        const whole = makeMulticam(p, [p.segments[0], p.overlays[0]], '2', new Map([['2', lag]])).project
        const [shot] = whole.segments, ids = angleList(whole, shot).map(({ id }: { id: string }) => id)
        const times = [2, 2.7, 3.1, 4.9, 5].map((time) => Math.round(time * fps) / fps)
        const cut = applySwitches(whole, times.map((time, i) => ({ time, clipId: shot.clipId, angle: ids[(i + 1) % 2] })), Infinity)
        if (cut.segments.length !== 6) throw Error(cut.segments.length + ' parts')
        const [a, b] = await Promise.all([whole, cut].map((one) => mixdown(one)))
        let most = 0, loud = 0
        for (const channel of [0, 1]) {
          const x = a.getChannelData(channel), y = b.getChannelData(channel)
          for (let i = 0; i < Math.max(x.length, y.length); i++) {
            most = Math.max(most, Math.abs((x[i] ?? 0) - (y[i] ?? 0)))
            loud = Math.max(loud, Math.abs(x[i] ?? 0))
          }
        }
        if (loud < 0.1) throw Error('silent')
        results[`${fps} fps, ${name}`] = most * 32768
      }
    return results
  }, source)
  console.log('16-bit steps', steps)
  for (const [name, step] of Object.entries(steps)) expect(step, name).toBeLessThan(0.5)
})
