import type { Answer, Message } from './commands/page'
import { isDesktop } from './popover'

declare global {
  interface Window {
    /** Only in the hidden page of the desktop app. The main process calls it. */
    mattcutCommand?: (message: Message) => Promise<Answer>
  }
}

if (isDesktop && new URLSearchParams(location.search).get('commands') === '1')
  window.mattcutCommand = async (message) => (await import('./commands/page')).carryOut(message)
else void import('./main')
