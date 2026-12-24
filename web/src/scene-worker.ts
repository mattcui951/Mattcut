import { ALL_FORMATS, Input, UrlSource, VideoSampleSink } from 'mediabunny'
import type { WorkerReply } from './work'
import { difference, toHsl, type FrameScore } from './scene-score'

export type SceneRequest = { url: string; from: number; to: number }
const longSide = 160

const reply = (message: WorkerReply<FrameScore[]>) => globalThis.postMessage(message)

globalThis.addEventListener('message', async ({ data: { url, from, to } }: MessageEvent<SceneRequest>) => {
  try {
    const track = await new Input({ formats: ALL_FORMATS, source: new UrlSource(url) }).getPrimaryVideoTrack()
    if (!track || !(await track.canDecode())) throw Error('unreadable')
    const wide = await track.getDisplayWidth(), high = await track.getDisplayHeight(), scale = Math.min(1, longSide / Math.max(wide, high))
    const width = Math.max(1, Math.round(wide * scale)), height = Math.max(1, Math.round(high * scale))
    const context = new OffscreenCanvas(width, height).getContext('2d', { willReadFrequently: true })!
    const frames: FrameScore[] = []
    let last: Float32Array | undefined, told = 0
    for await (const sample of new VideoSampleSink(track).samples(from, to)) {
      const time = sample.timestamp
      sample.draw(context, 0, 0, width, height)
      sample.close()
      const now = toHsl(context.getImageData(0, 0, width, height).data)
      frames.push({ time, score: last && difference(last, now) })
      last = now
      if (performance.now() - told < 100) continue
      told = performance.now()
      reply({ progress: Math.min(1, Math.max(0, (time - from) / (to - from))) })
    }
    if (!frames.length) throw Error('unreadable')
    reply({ done: frames })
  } catch {
    reply({ error: 'MattCut cannot read the frames of this video.' })
  }
})
