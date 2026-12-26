import { closing } from './commands/host'
import { isDesktop } from './popover'

declare global {
  interface Window {
    /** Only in the desktop app. The main process calls it with a command, in the window and in the hidden page. */
    mattcutCommand?: (message: never) => Promise<unknown>
    /** Only in the window of the desktop app. */
    mattcutClosing?: typeof closing
  }
}

const hidden = isDesktop && new URLSearchParams(location.search).get('commands') === '1'
if (hidden) window.mattcutCommand = async (message) => {
  const [{ converse }, { carryOut }] = await Promise.all([import('./commands/port'), import('./commands/page')])
  return converse(message, carryOut)
}
else {
  if (isDesktop) window.mattcutCommand = async (message) => {
    const [{ converse }, { carryOut }] = await Promise.all([import('./commands/port'), import('./commands/window')])
    return converse(message, carryOut)
  }
  if (isDesktop) window.mattcutClosing = closing
  void import('./main')
  if (isDesktop) void Promise.all([import('./command-exports'), import('./cache')]).then(([{ watchExports }, { pauseJobs }]) => watchExports((on) => pauseJobs('command export', on)))
}
