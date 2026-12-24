import type { InputTrack } from 'mediabunny'
import { decodeCameraAudio } from './audio'
import { loadMedia, type Media } from './project'

const names: Record<string, string> = { avc: 'H.264', hevc: 'H.265 (HEVC)', vp8: 'VP8', vp9: 'VP9', av1: 'AV1', prores: 'ProRes' }
/** Codes of MP4, MOV, Matroska and MPEG transport streams for what Mediabunny has no name for. */
const codes: [RegExp, string][] = [
  [/^(m2v1|hdv\w|xdv\w|xd5\w|mx[345][np]|V_MPEG2|2)$/i, 'MPEG-2'],
  [/^(V_MPEG4\/ISO|xvid|divx|dx50|fmp4|16$)/i, 'MPEG-4 Part 2'],
  [/^(mjp|jpeg|V_MJPEG)/i, 'Motion JPEG'],
  [/^(avdn|avdh|V_DNXHD)/i, 'DNxHD'],
]
/** The kinds of video that MP4 calls mp4v, by the number in the esds box. */
const mp4v = (type?: number) =>
  type === 0x20 ? 'MPEG-4 Part 2' : type !== undefined && type >= 0x60 && type <= 0x65 ? 'MPEG-2' : type === 0x6c ? 'Motion JPEG' : 'mp4v'

const text = (bytes: Uint8Array, at: number) => String.fromCharCode(...bytes.subarray(at, at + 4))
/** Reads that number, which Mediabunny does not tell. */
async function objectType(file: File) {
  for (let at = 0; at + 16 <= file.size; ) {
    const head = new DataView(await file.slice(at, at + 16).arrayBuffer())
    const size = head.getUint32(0) === 1 ? Number(head.getBigUint64(8)) : head.getUint32(0) || file.size - at
    if (size < 8) return
    if (head.getUint32(4) !== 0x6d6f6f76) {
      at += size
      continue
    }
    const moov = new Uint8Array(await file.slice(at, at + size).arrayBuffer())
    let esds = moov.findIndex((one, i) => one === 0x6d && text(moov, i) === 'mp4v')
    while (esds >= 0 && esds < moov.length && text(moov, esds) !== 'esds') esds++
    // Name, version, then descriptor 3 with an id and flags, then descriptor 4 whose first byte is the number.
    let i = esds + 8
    const length = () => {
      i++
      while (moov[i++] & 0x80);
    }
    if (esds < 0 || moov[i] !== 3) return
    length()
    i += 3
    if (moov[i] !== 4) return
    length()
    return moov[i]
  }
}
async function codecName(file: File, track: InputTrack) {
  const codec = await track.getCodec()
  if (codec) return names[codec] ?? codec
  const code = await track.getInternalCodecId()
  if (code === 'mp4v') return mp4v(await objectType(file).catch(() => undefined))
  return codes.find(([pattern]) => pattern.test(String(code)))?.[1] ?? String(code ?? 'an unknown codec')
}

async function open(file: File) {
  const { ALL_FORMATS, BlobSource, Input } = await import('mediabunny')
  return new Input({ formats: ALL_FORMATS, source: new BlobSource(file) })
}

/** Says why a file could not be read as a picture or video, or as sound. */
export async function whyNot(file: File, wanted: 'picture' | 'sound'): Promise<string> {
  const { name } = file, convert = `Convert it to ${wanted === 'sound' ? 'WAV or MP3' : 'MP4 with H.264'}.`
  if (!file.size) return `${name} is empty.`
  const damaged = `${name} is damaged or incomplete.`
  if (/^image\/(png|jpeg|webp|avif|gif|bmp|svg)/.test(file.type) || /\.(png|jpe?g|webp|avif)$/i.test(name)) return damaged
  const input = await open(file)
  try {
    const { EncodedPacketSink } = await import('mediabunny')
    if (!(await input.canRead())) return `${name} is not a video, picture or sound file that MattCut can read.`
    const video = await input.getPrimaryVideoTrack(), audio = await input.getPrimaryAudioTrack()
    const track = wanted === 'sound' ? audio : video
    if (!track) {
      if (audio) return `${name} has no video. Add it as sound in Audio.`
      return video ? `${name} has no sound.` : damaged
    }
    const code = await track.getCodecParameterString()
    const plays = code && document.createElement('video').canPlayType(`${wanted === 'sound' ? 'audio' : 'video'}/mp4; codecs="${code}"`)
    // The browser knows the codec, so its data is damaged, or only its container is unknown.
    if (plays || (await track.canDecode()))
      return (await new EncodedPacketSink(track).getFirstPacket()) ? `${name} is in a format that MattCut cannot play here. ${convert}` : damaged
    return `${name} uses ${await codecName(file, track)}, which MattCut cannot play here. ${convert}`
  } catch {
    return damaged
  } finally {
    input.dispose()
  }
}

/** The codec of the sound that a playable video has, when this browser cannot decode it. */
async function lostSound(media: Media): Promise<string | undefined> {
  const input = await open(media.file!)
  try {
    const track = await input.getPrimaryAudioTrack()
    if (!track || (await track.canDecode())) return
    // Playback knows other ways to read it, so they decide.
    return await decodeCameraAudio(media.file!, media.duration).then(() => undefined, () => codecName(media.file!, track))
  } catch {
    // The video plays, although Mediabunny cannot read its file.
  } finally {
    input.dispose()
  }
}

/** Loads a picture or video, and says what is wrong with it or with its sound. */
export async function importMedia(file: File, load: () => Promise<Media> = () => loadMedia(file)): Promise<{ media?: Media; problem?: string }> {
  let media
  try {
    if (!file.size) throw Error('Nothing to load.')
    media = await load()
  } catch {
    return { problem: await whyNot(file, 'picture') }
  }
  const codec = media.kind === 'video' ? await lostSound(media) : undefined
  return { media, problem: codec && `${file.name} was added without sound, because its sound uses ${codec}.` }
}
