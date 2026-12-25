import type { Session } from '../session'

/** The editor in the window, as commands see it. */
export type Host = {
  session: Session
  /** The window works on something with its waiting text, or changes its project. */
  busy: () => boolean
  open: (id: string) => Promise<void>
}
let ready: (host: Host) => void
export const host = { promise: new Promise<Host>((done) => { ready = done }), attach: (one: Host) => ready(one) }
