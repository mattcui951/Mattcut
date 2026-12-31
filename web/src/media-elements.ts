// Reads sources through the page's own video and image elements, for what the export worker cannot decode.
import { hair, type Clip } from './model'
import { disposeVideo, loopTime, videoElement } from './render-composition'
import { abortable, type ReadImage, type ReadVideo, type Readers } from './render-media'

function readImage(clip: Clip, signal: AbortSignal): Promise<ReadImage> {
  const image = new Image()
  image.crossOrigin = 'anonymous'
  image.decoding = 'async'
  image.src = clip.url
  return abortable(image.decode(), signal).then(
    () => ({ picture: image, close: () => image.removeAttribute('src') }),
    (error) => {
      image.removeAttribute('src')
      throw error
    },
  )
}

function waitForVideo(video: HTMLVideoElement, ready: () => boolean, signal: AbortSignal, ms = 12_000): Promise<void> {
  if (video.error) return Promise.reject(new Error(video.error.message))
  if (ready()) return Promise.resolve()
  return new Promise<void>((resolve, reject) => {
    const events = ['loadedmetadata', 'loadeddata', 'canplay', 'seeked']
    const finish = (error?: unknown) => {
      window.clearTimeout(timeout)
      for (const event of events) video.removeEventListener(event, onReady)
      video.removeEventListener('error', onError)
      signal.removeEventListener('abort', onAbort)
      if (error === undefined) resolve()
      else reject(error)
    }
    const onReady = () => {
      if (ready()) finish()
    }
    const onError = () => finish(new Error(video.error?.message || 'Video could not be decoded.'))
    const onAbort = () => finish(signal.reason)
    const timeout = window.setTimeout(
      () => finish(new Error('Timed out while seeking the source video.')),
      ms,
    )
    for (const event of events) video.addEventListener(event, onReady)
    video.addEventListener('error', onError, { once: true })
    if (signal.aborted) onAbort()
    else signal.addEventListener('abort', onAbort, { once: true })
  })
}

function nativeVideo(clip: Clip, signal: AbortSignal): ReadVideo {
  const video = videoElement()
  video.src = clip.url
  let sought = false
  return {
    async frame(time) {
      await waitForVideo(video, () => video.readyState >= HTMLMediaElement.HAVE_METADATA, signal)
      // A hair later: currentTime is cut to microseconds, which can give the picture before.
      // A seek before the first picture is there can give an empty one. A browser may load it only after a seek, so the wait ends.
      if (!sought)
        await waitForVideo(video, () => video.readyState >= HTMLMediaElement.HAVE_CURRENT_DATA, signal, 10_000).catch((error) => {
          if (signal.aborted || video.error) throw error
        })
      sought = true
      const target = Math.min(loopTime(time, video.duration) + hair, video.duration)
      if (Math.abs(video.currentTime - target) > 0.0001) video.currentTime = target
      await waitForVideo(
        video,
        () => !video.seeking && video.readyState >= HTMLMediaElement.HAVE_CURRENT_DATA,
        signal,
      )
      return video
    },
    dispose: () => disposeVideo(video),
  }
}

export const elementReaders: Readers = { image: readImage, video: nativeVideo }
