import { uid, type Draft, type Project } from '../src/project'
import type { Store } from '../src/commands/sessions'

type Saved = { project: Project; updated: number; revision: number; old?: true; deletedAt?: number }
/** The saved projects in memory, with the rules of project.ts. `full` makes every save fail. */
export function madeUpStore() {
  const records = new Map<string, Saved>()
  let now = 1e12
  /** Saves of one page. Those of one project happen one after another. */
  const saver = () => {
    const last = new Map<string, Promise<undefined>>()
    return (project: Project, revision = 0) => {
      const job = (last.get(project.id) ?? Promise.resolve()).catch(() => {}).then(async (): Promise<undefined> => {
        await new Promise((done) => setImmediate(done))
        await store.wait()
        if (store.full) throw Error('No space.')
        store.saves++
        store.put(project, { revision })
      })
      last.set(project.id, job)
      return job
    }
  }
  const store = {
    versions: undefined,
    records, saver, saveProject: saver(), full: false, saves: 0,
    /** Comes before everything that is read or saved. */
    wait: async () => {},
    put(project: Project, more: Partial<Saved> = {}) { records.set(project.id, { project, revision: 0, updated: ++now, ...more }) },
    async projects() {
      await store.wait()
      const list = [...records.values()].sort((a, b) => b.updated - a.updated)
      return list.map(({ project: { id, name, upgradedFrom }, updated, revision, old, deletedAt = 0 }): Draft => ({
        id, name, upgradedFrom, updated, revision, formatVersion: old ? undefined : 3,
        original: list.some(({ project }) => project.upgradedFrom === id), deleted: updated <= deletedAt,
      }))
    },
    async restore(id: string) {
      await store.wait()
      const found = records.get(id)
      if (!found) throw Error('That local project is unavailable.')
      return { project: found.old ? { ...found.project, id: uid(), upgradedFrom: id } : found.project, revision: found.revision }
    },
    async deleteProject(id: string) { records.get(id)!.deletedAt = ++now },
    async undelete(id: string) { records.get(id)!.deletedAt = undefined },
    async removeForGood(ids: string[]) { for (const id of ids) records.delete(id) },
    async duplicateProject(id: string, current: string) {
      const { project } = await store.restore(id), copy = { ...project, id: uid(), upgradedFrom: undefined, name: project.name + ' copy' }
      await store.saveProject(copy)
      records.get(current)!.updated = ++now
      return { id: copy.id, name: copy.name }
    },
  }
  return store satisfies Store
}
