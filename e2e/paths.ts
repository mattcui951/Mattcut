import { homedir } from 'node:os'
import { isAbsolute, join, relative, resolve } from 'node:path'

export const root = resolve(import.meta.dirname, '..')
export const fixtures = join(import.meta.dirname, '.fixtures')
export const releasedApp = join(fixtures, 'released-app')
export const oldApp = join(fixtures, 'old-app')
export const lastApp = join(fixtures, 'last-app')
export const earlierApp = join(fixtures, 'earlier-app')
export const versionOneApp = join(fixtures, 'version-one-app')
export const results = join(import.meta.dirname, '.results')
export const fixture = (name: string) => join(fixtures, name)

/** Shows where a test is about to write, and stops it when that is a folder of the person at this computer. `more` are such folders that lie elsewhere. */
export function notOfTheOwner(targets: Record<string, string>, more: string[] = []) {
  const { APPDATA, OneDrive } = process.env
  const owned = [...['Documents', 'Desktop', 'Downloads'].map((name) => join(homedir(), name)), ...(APPDATA ? [join(APPDATA, 'MattCut')] : []), ...(OneDrive ? [OneDrive] : []), ...more]
  for (const [what, path] of Object.entries(targets)) {
    const inside = owned.find((folder) => {
      const way = relative(folder, resolve(path))
      return !way.startsWith('..') && !isAbsolute(way)
    })
    if (inside) throw new Error(`${what} would go to ${path}, which is in ${inside}.`)
    console.log(`${what} goes to ${path}`)
  }
  console.log('Nothing goes to ' + [...new Set(owned)].join(', '))
}
