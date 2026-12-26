import type { SaveState, Session } from '../session'

/** The editor in the window, as commands see it. */
export type Host = {
  session: Session
  /** The window works on something with its waiting text, or changes its project. */
  busy: () => boolean
  open: (id: string) => Promise<void>
  /** Makes an edit of a number that is still being typed, and of the angle switches of a playback. */
  settle: () => void
  /** Saves what is not saved yet, and asks the person when that takes long or fails. Says whether the window may close. */
  mayClose: () => Promise<boolean>
}
let ready: (host: Host) => void
export const host = { promise: new Promise<Host>((done) => { ready = done }), attach: (one: Host) => ready(one) }
let editor: Host | undefined
void host.promise.then((one) => { editor = one })
/** What the main process asks before the window closes. Before the editor is there nothing can be unsaved. */
export const closing = {
  state(): SaveState {
    editor?.settle()
    return editor?.session.saveState ?? 'saved'
  },
  /** Waits for another state than `known`. */
  next: async (known: SaveState | null) => (await host.promise).session.until((state) => state !== known),
  mayClose: async () => !editor || editor.mayClose(),
  /** Whether the person sees the question before the window closes. */
  asks: () => !!document.querySelector('dialog[open][data-leaving="close"]'),
}
