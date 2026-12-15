export type CaptureMode = 'screen' | 'camera' | 'both'
export type CaptureOptions = {
  mode: CaptureMode
  camera: string
  microphone: string
  mic: boolean
  system: boolean
}

type InputKind = 'screen' | 'camera' | 'microphone' | 'camera and microphone'

export function stopStream(stream: MediaStream) {
  stream.getTracks().forEach((track) => track.stop())
}

export function captureError(error: unknown, input: InputKind | 'recording') {
  const name = error instanceof Error ? error.name : ''
  if (name === 'NotAllowedError' || name === 'SecurityError') {
    if (input === 'screen')
      return 'Screen sharing was canceled or blocked. Check browser permissions and try again.'
    return `Allow ${input} access in your browser and system settings, then try again.`
  }
  if (name === 'NotFoundError' || name === 'OverconstrainedError')
    return `The selected ${input} is unavailable. Reconnect it or choose another source.`
  if (name === 'NotReadableError')
    return `The ${input} could not be opened. Close any app using it and try again.`
  if (name === 'AbortError') return `The ${input} could not be opened. Try again.`
  if (name === 'InvalidStateError' && input === 'screen')
    return 'Return to this editor tab and try sharing again.'
  return error instanceof Error ? error.message : 'Could not start recording. Try again.'
}

export function deviceConstraints(options: CaptureOptions): MediaStreamConstraints {
  return {
    video: options.mode !== 'screen' && {
      width: { ideal: 1280 },
      height: { ideal: 720 },
      frameRate: { ideal: 30 },
      ...(options.camera && { deviceId: { exact: options.camera } }),
    },
    audio: options.mic && (options.microphone ? { deviceId: { exact: options.microphone } } : true),
  }
}

export async function openCapture(options: CaptureOptions, signal: AbortSignal) {
  const streams: MediaStream[] = []
  const cleanups: (() => void)[] = []
  signal.addEventListener(
    'abort',
    () => {
      streams.forEach(stopStream)
      cleanups.forEach((cleanup) => cleanup())
    },
    { once: true },
  )

  const adopt = (stream: MediaStream) => {
    streams.push(stream)
    if (signal.aborted) stopStream(stream)
    signal.throwIfAborted()
    return stream
  }
  const devices = navigator.mediaDevices
  let input: InputKind | 'recording' = 'screen'
  try {
    // Start the browser picker directly from the button's user gesture.
    const displayOptions = {
      video: { frameRate: { ideal: 30, max: 30 } },
      audio: options.system,
      systemAudio: options.system ? 'include' : 'exclude',
      selfBrowserSurface: 'exclude',
    }
    const display = options.mode !== 'camera' ? adopt(await devices.getDisplayMedia(displayOptions)) : null
    const camera = options.mode !== 'screen'
    input = camera && options.mic ? 'camera and microphone' : camera ? 'camera' : 'microphone'
    const local = camera || options.mic ? adopt(await devices.getUserMedia(deviceConstraints(options))) : null
    input = 'recording'
    const screenTrack = display?.getVideoTracks()[0]
    const cameraTrack = camera ? local?.getVideoTracks()[0] : undefined
    const audioTracks: MediaStreamTrack[] = [
      ...(options.system ? (display?.getAudioTracks() ?? []) : []),
      ...(options.mic ? (local?.getAudioTracks() ?? []) : []),
    ]
    const sourceTrack = screenTrack ?? cameraTrack
    const sources = streams
      .flatMap((stream) => stream.getTracks())
      .filter((track) => track.kind === 'video' || audioTracks.includes(track))
    if (!sourceTrack || sources.some((track) => track.readyState === 'ended'))
      throw new Error('A capture source ended. Choose a source and try again.')

    const video =
      screenTrack && cameraTrack
        ? (await composite(screenTrack, cameraTrack, signal, adopt, cleanups)).getVideoTracks()[0]
        : sourceTrack
    let audio = audioTracks[0]
    if (audioTracks.length > 1) {
      const context = new AudioContext()
      cleanups.push(() => {
        void context.close().catch(() => undefined)
      })
      const destination = context.createMediaStreamDestination()
      adopt(destination.stream)
      for (const track of audioTracks) {
        const source = context.createMediaStreamSource(new MediaStream([track]))
        const gain = context.createGain()
        gain.gain.value = 1 / Math.sqrt(audioTracks.length)
        source.connect(gain).connect(destination)
      }
      await context.resume()
      signal.throwIfAborted()
      audio = destination.stream.getAudioTracks()[0]
    }
    const audioStatus =
      options.system && display && !display.getAudioTracks().length
        ? 'The shared source supplied no audio. To include it, enable audio in the browser sharing picker or choose another source.'
        : ''
    return { stream: new MediaStream(audio ? [video, audio] : [video]), sources, audioStatus }
  } catch (error) {
    throw new Error(captureError(error, input))
  }
}

async function composite(
  screen: MediaStreamTrack,
  camera: MediaStreamTrack,
  signal: AbortSignal,
  adopt: (stream: MediaStream) => MediaStream,
  cleanups: (() => void)[],
) {
  const canvas = document.createElement('canvas')
  const ctx = canvas.getContext('2d', { alpha: false })
  if (!ctx || typeof canvas.captureStream !== 'function')
    throw new Error('This browser cannot combine screen and camera. Choose one source.')

  const videos = [screen, camera].map((track) => {
    const video = document.createElement('video')
    video.muted = true
    video.playsInline = true
    video.srcObject = new MediaStream([track])
    cleanups.push(() => {
      video.pause()
      video.srcObject = null
    })
    return video
  })
  await Promise.all(videos.map((video) => video.play()))
  signal.throwIfAborted()
  const [background, inset] = videos
  const scale = Math.min(1, 1920 / Math.max(background.videoWidth, background.videoHeight))
  canvas.width = Math.max(2, Math.round((background.videoWidth * scale) / 2) * 2)
  canvas.height = Math.max(2, Math.round((background.videoHeight * scale) / 2) * 2)

  function paint() {
    const w = canvas.width
    const h = canvas.height
    if (background.readyState >= 2 && background.videoWidth) {
      const fit = Math.min(w / background.videoWidth, h / background.videoHeight)
      const width = background.videoWidth * fit
      const height = background.videoHeight * fit
      ctx!.fillStyle = '#101114'
      ctx!.fillRect(0, 0, w, h)
      ctx!.drawImage(background, (w - width) / 2, (h - height) / 2, width, height)
    }
    if (inset.readyState >= 2 && inset.videoWidth) {
      const insetScale = Math.min((w * 0.24) / inset.videoWidth, (h * 0.32) / inset.videoHeight)
      const width = inset.videoWidth * insetScale
      const height = inset.videoHeight * insetScale
      const gap = Math.min(w, h) * 0.025
      const left = w - width - gap
      const top = h - height - gap
      ctx!.fillStyle = '#101114'
      ctx!.fillRect(left - 2, top - 2, width + 4, height + 4)
      ctx!.drawImage(inset, left, top, width, height)
    }
  }

  paint()
  const stream = adopt(canvas.captureStream(30))
  // Timers continue when the editor is hidden behind the tab being recorded.
  const timer = window.setInterval(paint, 1000 / 30)
  cleanups.push(() => window.clearInterval(timer))
  return stream
}

export function startRecorder(
  stream: MediaStream,
  onData: (event: BlobEvent) => void,
  onStop: () => void,
  onError: () => void,
) {
  const audio = stream.getAudioTracks().length > 0
  const types = [
    audio ? 'video/webm;codecs=vp8,opus' : 'video/webm;codecs=vp8',
    'video/webm',
    audio ? 'video/mp4;codecs=avc1.42001E,mp4a.40.2' : 'video/mp4;codecs=avc1.42001E',
    'video/mp4',
    '',
  ]
  for (const mimeType of types) {
    if (mimeType && !MediaRecorder.isTypeSupported(mimeType)) continue
    try {
      const recorder = new MediaRecorder(stream, mimeType ? { mimeType } : undefined)
      recorder.ondataavailable = onData
      recorder.onstop = onStop
      recorder.onerror = onError
      recorder.start(1000)
      return recorder
    } catch {
      // A browser can advertise a codec it cannot encode with these tracks.
    }
  }
  throw new Error(
    'This browser could not encode the selected sources. Try another browser or a different capture mode.',
  )
}

export async function recordingFile(chunks: Blob[], mime: string, mode: CaptureMode) {
  if (!chunks.some((chunk) => chunk.size))
    throw new Error('No video frames were recorded. Let the recording run for a moment and try again.')
  const webm = /webm/i.test(mime || chunks[0].type)
  const extension = webm ? 'webm' : 'mp4'
  const format = webm ? 'video/webm' : 'video/mp4'
  const raw = new Blob(chunks, { type: format })
  const { BlobSource, BufferTarget, Conversion, Input, MP4, Mp4OutputFormat, Output, WEBM, WebMOutputFormat } =
    await import('mediabunny')
  // MediaRecorder can omit finite duration and seek metadata from streamed chunks.
  const target = new BufferTarget()
  const input = new Input({ source: new BlobSource(raw), formats: [webm ? WEBM : MP4] })
  try {
    const output = new Output({
      target,
      format: webm ? new WebMOutputFormat() : new Mp4OutputFormat({ fastStart: false }),
    })
    const conversion = await Conversion.init({ input, output, showWarnings: false })
    if (!conversion.isValid || conversion.discardedTracks.length)
      throw new Error('The recording could not be finalized. Try a different capture mode or browser.')
    await conversion.execute()
  } finally {
    input.dispose()
  }
  if (!target.buffer?.byteLength) throw new Error('The browser produced an empty recording. Try again.')
  const label = mode === 'camera' ? 'Camera' : mode === 'both' ? 'Screen and camera' : 'Screen'
  const timestamp = new Date().toISOString().slice(0, 19).replace(/:/g, '-')
  return new File([target.buffer], `${label} recording ${timestamp}.${extension}`, { type: format })
}
