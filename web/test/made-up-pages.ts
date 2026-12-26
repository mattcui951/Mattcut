import { registerHooks } from 'node:module'
import { MadeUpDisk, type MadeUpPage } from './made-up-indexeddb'

// Every page has modules of its own, as in the browser, so a new page is a restart.
registerHooks({
  resolve(specifier, context, next) {
    const found = next(specifier, context), page = /[?&]page=(\d+)/.exec(context.parentURL ?? '')?.[1]
    if (!page || !found.url.includes('/web/src/') || found.url.includes('page=')) return found
    return { ...found, url: `${found.url}${found.url.includes('?') ? '&' : '?'}page=${page}` }
  },
})
Object.assign(globalThis, { location: new URL('mattcut://app/mattcut/') })
let links = 0
URL.createObjectURL = () => `blob:made-up/${++links}`
URL.revokeObjectURL = () => {}

const clock = Date.now
/** How far the clock is ahead. */
export const time = { ahead: 0 }
Date.now = () => clock() + time.ahead
export const day = 24 * 60 * 60 * 1000

type Modules = { project: typeof import('../src/project'); session: typeof import('../src/session'); versions: typeof import('../src/versions') }
export type Page = Modules & { base: MadeUpPage; keeper: import('../src/versions').Versions; load: <T>(name: string) => Promise<T> }
let pages = 0
/** Starts a page on the storage of a profile. */
export async function startPage(disk = new MadeUpDisk()): Promise<Page> {
  const load = <T>(name: string): Promise<T> => import(`../src/${name}?page=${number}`), number = ++pages, base = disk.page()
  const [project, session, versions] = [await load<Modules['project']>('project'), await load<Modules['session']>('session'), await load<Modules['versions']>('versions')]
  // Each page keeps its own connections, which are opened here.
  Object.assign(globalThis, { indexedDB: base })
  await project.projects()
  await project.versions!.projects()
  base.count = 0
  return { project, session, versions, base, keeper: project.versions!, load }
}
/** Lets every page have every project, as when no other page is open. */
export const alone = (_: string, work: () => Promise<void>) => work()
