import { CommandError } from './commands/command'

const lock = 'mattcut-command-export', patience = 5000
type Channel = Pick<BroadcastChannel, 'postMessage' | 'onmessage' | 'close'>
type Locks = Pick<LockManager, 'request' | 'query'>
export const exportChannel = () => new BroadcastChannel(lock)

/** Lets commands export one after another, and tells the window about each export. */
export async function exportAlone<T>(work: () => Promise<T>, signal: AbortSignal, channel: Channel = exportChannel(), locks: Locks = navigator.locks): Promise<T> {
  const late = new AbortController(), timer = setTimeout(() => late.abort(new CommandError(4, 'Another export is running.')), patience)
  try {
    return await locks.request(lock, { signal: AbortSignal.any([signal, late.signal]) }, () => {
      clearTimeout(timer)
      channel.postMessage('begun')
      return work()
    })
  } finally {
    clearTimeout(timer)
    channel.close()
  }
}

/** Calls `pause` in the window while a command exports. Its lock shows the end, also when the page of the export is gone. */
export async function watchExports(pause: (on: boolean) => void, channel: Channel = exportChannel(), locks: Locks = navigator.locks) {
  let waiting = 0
  const begun = () => {
    waiting++
    pause(true)
    void locks.request(lock, { mode: 'shared' }, () => {}).finally(() => { if (!--waiting) pause(false) })
  }
  channel.onmessage = begun
  // The window can open in the middle of an export.
  const { held = [] } = await locks.query()
  if (held.some(({ name, mode }) => name === lock && mode === 'exclusive')) begun()
}
