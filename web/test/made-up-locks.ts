type Request = { held: (lock: unknown) => unknown; done: (value: unknown) => void }
/** Web Locks and a BroadcastChannel in memory, as one browser has them for all of its pages. `wait` comes before each lock and each word. */
export function browser(wait = async () => {}) {
  const queues = new Map<string, Request[]>(), channels: { onmessage: ((event: MessageEvent) => void) | null }[] = [], words: object[] = []
  function next(name: string) {
    const [first] = queues.get(name) ?? []
    if (!first) return
    queueMicrotask(async () => {
      await wait()
      first.done(await first.held({ name }))
      queues.get(name)!.shift()
      next(name)
    })
  }
  return {
    words,
    /** The names of the locks that a page has or waits for. */
    get locked() { return [...queues].filter(([, { length }]) => length).map(([name]) => name.replace('mattcut-project:', '')).sort() },
    locks: {
      request(name: string, { signal, ifAvailable }: LockOptions, held: (lock: unknown) => unknown) {
        const queue = queues.get(name) ?? []
        queues.set(name, queue)
        if (ifAvailable && queue.length) return wait().then(() => held(null))
        return new Promise<unknown>((done, failed) => {
          const request = { held, done }
          signal?.addEventListener('abort', () => {
            const at = queue.indexOf(request)
            if (at < 1) return
            queue.splice(at, 1)
            failed(signal.reason)
          })
          if (queue.push(request) === 1) next(name)
        })
      },
    },
    channel() {
      let said = Promise.resolve()
      const own: (typeof channels)[number] & { postMessage: (word: object) => void } = {
        onmessage: null,
        postMessage(word) {
          words.push(word)
          // The words of a page arrive in their order.
          said = said.then(() => new Promise<void>((done) => setImmediate(done))).then(wait).then(() => {
            for (const other of channels) if (other !== own) other.onmessage?.({ data: structuredClone(word) } as MessageEvent)
          })
        },
      }
      channels.push(own)
      return own
    },
  }
}
export const settled = () => new Promise((done) => setImmediate(() => setImmediate(() => setImmediate(done))))
