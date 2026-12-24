export type WorkerReply<T> = { progress: number } | { done: T } | { error: string }

/** Gives a worker one job. The worker stops at once when the signal does. */
export function work<T>(worker: Worker, job: unknown, onProgress: (share: number) => void, signal: AbortSignal, transfer: Transferable[] = []): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    signal.addEventListener('abort', () => reject(signal.reason), { once: true })
    worker.onmessage = ({ data }: MessageEvent<WorkerReply<T>>) => {
      if ('progress' in data) onProgress(data.progress)
      else if ('done' in data) resolve(data.done)
      else if ('error' in data) reject(Error(data.error))
    }
    worker.onerror = (event) => {
      event.preventDefault()
      reject(Error(event.message || 'Could not complete this action.'))
    }
    worker.postMessage(job, transfer)
  }).finally(() => worker.terminate())
}
