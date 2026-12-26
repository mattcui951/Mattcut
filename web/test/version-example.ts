import assert from 'node:assert/strict'
import type { Media, Project } from '../src/project'
import type { Origin, Session } from '../src/session'
import { contentOf, MadeUpDisk, madeUpFile } from './made-up-indexeddb'
import { startPage, type Page } from './made-up-pages'
import { clip, example } from './session-example'

let last = 0
export const media = (content: string, more?: Parameters<typeof madeUpFile>[1]): Media => {
  const file = madeUpFile(content, more)
  return clip('clip-' + ++last, 'video', 4, { file, name: file.name, url: 'blob:made-up/clip' })
}
/** A project without files. */
export const plain = (id: string): Project => ({ ...example(), id, audio: [] })
export const withFiles = (id: string, ...contents: string[]): Project => ({ ...plain(id), clips: [...example().clips, ...contents.map((content) => media(content))] })

/** Everything of a project that is saved, except its name and the links to its files. */
export async function whole(page: Page, project: Project) {
  const { updated: _, revision: __, ...record } = page.project.recordOf({ ...project, name: '', id: '' }, 0), files: File[] = []
  const text = JSON.stringify(record, (key, value) => {
    if (key === 'url') return undefined
    if (!(value instanceof File)) return value
    files.push(value)
    return [value.name, value.type, value.lastModified]
  })
  return [text, ...(await Promise.all(files.map(contentOf)))]
}
export async function open(page: Page, id: string) {
  const session = new page.session.Session(), { project, revision } = await page.project.restore(id), said: string[] = []
  session.view = { cursor: () => ({ time: 0, ids: [] }), report: (message) => void said.push(message) }
  session.open(project, revision, false)
  return { session, said }
}
/** A page with one saved project that is open. */
export async function setup(project: Project, disk = new MadeUpDisk()) {
  const page = await startPage(disk)
  await page.project.saveProject(project)
  return { disk, page, id: project.id, ...(await open(page, project.id)) }
}
export type Change = (p: Project) => Project
/** A change of any kind by a command, with the path that all of them take. */
export async function command(session: Session, change: Change, more: { signal?: AbortSignal; rest?: () => Promise<void> } = {}) {
  const inside = session as unknown as { guarded(how: object, plan: () => object): Promise<string | undefined>; commit(base: Project, next: Project, origin: Origin, time: number): void }
  const made = await inside.guarded({ origin: 'command', asked: session.project.id, ...more }, () => {
    const base = session.project, next = change(base)
    return { next, act: () => inside.commit(base, next, 'command', 0) }
  })
  await session.saved()
  return made
}
export async function edit(session: Session, change: Change) {
  session.edit(session.project, change(session.project))
  await session.saved()
}
export const adds = (...contents: string[]): Change => (p) => ({ ...p, clips: [...p.clips, ...contents.map((content) => media(content))] })
export const drops = (...contents: string[]): Change => (p) => ({ ...p, clips: p.clips.filter(({ file }) => !contents.includes((file as ReturnType<typeof madeUpFile> | undefined)?.content ?? '')) })
export const sets = (stillSeconds: number): Change => (p) => ({ ...p, stillSeconds })
export const both = (...changes: Change[]): Change => (p) => changes.reduce((now, change) => change(now), p)
/** The contents that are kept for versions, sorted. */
export const kept = (disk: MadeUpDisk) => disk.rows('mattcut-versions', 'files').map(({ content }) => (content as ReturnType<typeof madeUpFile>).content).sort()
export const listed = async (page: Page, id: string) => (await page.keeper.list(id)).map((one) => one.id)

/** No file is kept that nobody needs: a version points to it, and the project does not have it, or has two of its key. With `strict` that is no reason. */
export async function checkFiles(page: Page, disk: MadeUpDisk, label: string, strict = false) {
  const versions = disk.rows('mattcut-versions', 'versions')
  const notes = disk.rows('mattcut-versions', 'kept'), files = disk.rows('mattcut-versions', 'files')
  assert.deepEqual(files.map(({ key }) => key).sort(), notes.map(({ key }) => key).sort(), `${label}: a file without its note`)
  for (const { key, projects, stamps } of notes) assert.deepEqual(Object.keys(stamps).sort(), projects.toSorted(), `${label}: the stamps of ${key}`)
  for (const { key, projects } of notes) for (const id of projects) {
    const { content } = files.find((one) => one.key === key)!
    assert.ok(versions.some((one) => one.project === id && JSON.stringify(one.record).includes(`"key":"${key}"`)), `${label}: nobody needs ${key}`)
    const record = disk.rows('mattcut-studio', 'projects').find((one) => one.id === id)!
    const alike = [...new Set(page.versions.filesOf(record as never).map((file) => (file as unknown as { content: string }).content))].filter((one) => one.split('@')[0] === (content as { content: string }).content.split('@')[0])
    assert.ok(strict ? !alike.includes((content as { content: string }).content) : alike.length > 1 || alike[0] !== (content as { content: string }).content, `${label}: the project has ${key} itself`)
  }
}
