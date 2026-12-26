import { join, resolve } from 'node:path'

export const root = resolve(import.meta.dirname, '..')
export const fixtures = join(import.meta.dirname, '.fixtures')
export const oldApp = join(fixtures, 'old-app')
export const lastApp = join(fixtures, 'last-app')
export const earlierApp = join(fixtures, 'earlier-app')
export const results = join(import.meta.dirname, '.results')
export const fixture = (name: string) => join(fixtures, name)
