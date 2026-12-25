import { uid, type Draft, type Project } from '../src/project'
import type { Store } from '../src/commands/sessions'

type Saved = { project: Project; updated: number; revision: number; old?: true; deletedAt?: number }
/** The saved projects in memory, with the rules of project.ts. `full` makes every save fail. */
export function madeUpStore() {
  const records = new Map<string, Saved>()
  let now = 1e12
  const store = {
    records, full: false, saves: 0,
    put(project: Project, more: Partial<Saved> = {}) { records.set(project.id, { project, revision: 0, updated: ++now, ...more }) },
    async projects() {
      const list = [...records.values()].sort((a, b) => b.updated - a.updated)
      return list.map(({ project: { id, name, upgradedFrom }, updated, revision, old, deletedAt = 0 }): Draft => ({
        id, name, upgradedFrom, updated, revision, formatVersion: old ? undefined : 3,
        original: list.some(({ project }) => project.upgradedFrom === id), deleted: updated <= deletedAt,
      }))
    },
    async restore(id: string) {
      const found = records.get(id)
      if (!found) throw Error('That local project is unavailable.')
      return { project: found.old ? { ...found.project, id: uid(), upgradedFrom: id } : found.project, revision: found.revision }
    },
    async saveProject(project: Project, revision = 0) {
      await new Promise((done) => setImmediate(done))
      if (store.full) throw Error('No space.')
      store.saves++
      store.put(project, { revision })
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
