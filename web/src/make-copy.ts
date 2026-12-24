import { ALL_FORMATS, BlobSource, CanvasSink, EncodedVideoPacketSource, Input, Mp4OutputFormat, NullTarget, Output, Quality, StreamTarget, VideoSample, VideoSampleSource, WebMOutputFormat, canEncodeVideo } from 'mediabunny'
import type { ExportFile } from './export-file'
import { readableTrack } from './render-media'

/** The short edge of a preview copy, and the seconds between the pictures that a jump can start from. */
export const copyEdge = 540
export const keyFrameInterval = 0.5
/** How long an encoder gets to settle, in seconds. */
const warmUp = 0.5

/** The size of a copy: even numbers in the shape of the source. */
export function copySize(width: number, height: number) {
  const scale = copyEdge / Math.min(width, height)
  const even = (value: number) => Math.round((value * scale) / 2) * 2
  return { width: even(width), height: even(height) }
}

/**
 * A picture in the format of the encoder. Browsers convert the pixels of a canvas with short factors, which moves flat
 * colors by several steps, and the copy must not look different from its source.
 */
function toYuv({ data, width, height }: ImageData) {
  const half = width / 2, size = width * height, yuv = new Uint8Array(size * 1.5)
  let u = size, v = size + size / 4
  for (let y = 0; y < height; y += 2)
    for (let x = 0; x < width; x += 2) {
      const at = y * width + x
      let r = 0, g = 0, b = 0
      for (const i of [at, at + 1, at + width, at + width + 1]) {
        const red = data[i * 4], green = data[i * 4 + 1], blue = data[i * 4 + 2]
        yuv[i] = 16.5 + 0.18258588 * red + 0.61423059 * green + 0.06200706 * blue
        r += red
        g += green
        b += blue
      }
      yuv[u++] = 128.5 + (-0.10064373 * r - 0.33857195 * g + 0.43921569 * b) / 4
      yuv[v++] = 128.5 + (0.43921569 * r - 0.39894216 * g - 0.04027352 * b) / 4
    }
  const plane = (offset: number, stride: number) => ({ offset, stride })
  return { yuv, layout: [plane(0, width), plane(size, half), plane(size * 1.25, half)] }
}
const colorSpace = { matrix: 'bt709', primaries: 'bt709', transfer: 'bt709', fullRange: false } as const

/** What a copy needs to know about a video. Nothing for one that cannot be decoded or that is transparent. */
export async function inspect(file: File) {
  const input = new Input({ formats: ALL_FORMATS, source: new BlobSource(file) })
  try {
    const track = await readableTrack(input)
    if (!track || (await track.canBeTransparent())) return
    const { averagePacketRate } = await track.computePacketStats(200)
    // A little more than 30, because the average of a few pictures is not exact.
    return { bitrate: averagePacketRate > 31 ? 5_000_000 : 3_000_000 }
  } catch {
    return
  } finally {
    input.dispose()
  }
}

/** A small video without sound that shows the same pictures at the same times. */
export async function makeCopy(
  { file, duration, bitrate }: { file: File; duration: number; bitrate: number },
  open: () => Promise<ExportFile | undefined>, turn: () => Promise<void>, onProgress: (share: number) => void,
): Promise<Blob> {
  const input = new Input({ formats: ALL_FORMATS, source: new BlobSource(file) })
  const target = await open()
  try {
    const track = await readableTrack(input)
    if (!target || !track) throw Error('Cannot make this copy.')
    const size = copySize(await track.getDisplayWidth(), await track.getDisplayHeight()), quality = new Quality({ bitrate })
    const h264 = await canEncodeVideo('avc', { ...size, quality })
    const format = () => (h264 ? new Mp4OutputFormat({ fastStart: false }) : new WebMOutputFormat())
    const output = new Output({ format: format(), target: new StreamTarget(target.writable, { chunked: true }) })
    const codec = h264 ? 'avc' : 'vp8', packets = new EncodedVideoPacketSource(codec)
    output.addVideoTrack(packets)
    await output.start()
    // An encoder starts with a guess and needs some pictures to find the right quality. It gets the first one for a
    // while, and only what comes after that is kept.
    let written = Promise.resolve(), meta: EncodedVideoChunkMetadata | undefined
    const video = new VideoSampleSource({
      codec, quality, keyFrameInterval,
      onEncodedPacket(packet, more) {
        meta ??= more
        const timestamp = packet.timestamp - warmUp
        if (timestamp > -0.001) written = written.then(() => packets.add(packet.clone({ timestamp: Math.max(0, timestamp) }), meta))
        written.catch(() => undefined)
      },
    })
    const encoding = new Output({ format: format(), target: new NullTarget() })
    encoding.addVideoTrack(video)
    await encoding.start()
    let shown = 0, first = true
    for await (const { canvas, timestamp, duration: length } of new CanvasSink(track, { ...size, fit: 'fill', poolSize: 1 }).canvases()) {
      await turn()
      // What lies before the start is not shown. The first picture that is shown counts from the start, as browsers do
      // with a video that begins late.
      const start = first ? 0 : timestamp
      if (timestamp + length <= 0 && timestamp < 0) continue
      const { yuv, layout } = toYuv((canvas as OffscreenCanvas).getContext('2d')!.getImageData(0, 0, size.width, size.height))
      const add = async (timestamp: number, duration: number, keyFrame?: boolean) => {
        const sample = new VideoSample(yuv, { format: 'I420', codedWidth: size.width, codedHeight: size.height, layout, colorSpace, timestamp, duration })
        try {
          await video.add(sample, { keyFrame })
          await written
        } finally {
          sample.close()
        }
      }
      if (first) for (let i = 0; i < warmUp * 30; i++) await add(i / 30, 1 / 30)
      await add(warmUp + start, timestamp + length - start, first || undefined)
      first = false
      if (start - shown > duration / 200) onProgress((shown = start) / duration)
    }
    await encoding.finalize()
    await written
    await output.finalize()
    return await target.finish(output.format.mimeType)
  } catch (error) {
    await target?.remove()
    throw error
  } finally {
    input.dispose()
  }
}
