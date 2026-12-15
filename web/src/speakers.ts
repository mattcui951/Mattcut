type Cue = { start: number; end: number }
type Progress = { label: string; fraction: number }
type SpeakerMessage =
  ({ type: 'progress' } & Progress) | { type: 'done'; labels: number[] } | { type: 'error'; message: string }

export async function identifySpeakers(
  samples: Float32Array,
  cues: Cue[],
  count: number,
  signal: AbortSignal,
  progress: (status: Progress) => void,
): Promise<number[]> {
  signal.throwIfAborted()
  if (!Number.isInteger(count) || count < 0 || count > 8)
    throw new RangeError('Choose Auto or 1 to 8 speakers.')
  if (!cues.length || !samples.length) return cues.map(() => 0)
  const worker = new Worker('/mattcut/speakers/identify.js', { type: 'module' })
  const fallback = 'Local speaker identification is unavailable. Reconnect to load it and try again.'
  let onAbort: (() => void) | undefined
  try {
    return await new Promise<number[]>((resolve, reject) => {
      onAbort = () => reject(signal.reason)
      signal.addEventListener('abort', onAbort, { once: true })
      if (signal.aborted) {
        onAbort()
        return
      }
      worker.onerror = () => reject(Error(fallback))
      worker.onmessageerror = () => reject(Error(fallback))
      worker.onmessage = ({ data }: MessageEvent<SpeakerMessage>) => {
        if (signal.aborted) return
        if (data.type === 'progress') progress({ label: data.label, fraction: data.fraction })
        if (data.type === 'done') resolve(data.labels)
        if (data.type === 'error') reject(Error(data.message || fallback))
      }
      worker.postMessage({ samples, cues, count })
    })
  } finally {
    if (onAbort) signal.removeEventListener('abort', onAbort)
    worker.terminate()
  }
}
