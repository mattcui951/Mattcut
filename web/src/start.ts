import { isDesktop } from './popover'

declare global {
  interface Window {
    /** Only in the desktop app. The main process calls it with a command, in the window and in the hidden page. */
    mattcutCommand?: (message: never) => Promise<unknown>
  }
}

const hidden = isDesktop && new URLSearchParams(location.search).get('commands') === '1'
if (hidden) window.mattcutCommand = async (message) => (await import('./commands/page')).carryOut(message)
else {
  if (isDesktop) window.mattcutCommand = async (message) => (await import('./commands/window')).carryOut(message)
  void import('./main')
}
