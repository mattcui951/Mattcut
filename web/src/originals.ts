// The browser reads an imported file from where it lies, so it is lost once somebody moves or changes it. The saved project has a copy.
import { notFound, sameFile } from './not-saved'
import { storedFiles, type Project } from './project'
import { distinct, isKnownCopy, isLinked, link } from './same-file'
import { filesOf, replaceFiles } from './versions'

/** The files of a project except linked ones, which stay where they are. */
export const ownFiles = (p: Project) => [...new Set(filesOf({ ...p, clips: p.clips.filter((clip) => !clip.linked) }))]

/** The files that cannot be read now. One byte tells it, because the browser compares size and time first. */
async function unreadable(files: File[]) {
  const read = await Promise.all(files.map((file) => file.slice(0, 1).arrayBuffer().then(() => true, () => false)))
  return files.filter((_, i) => !read[i])
}
/** The stored copies of a file. `storedFiles` has linked those that it knows by their place. Another one counts only when nothing else is like it, neither stored nor among the files that are `open`. */
export function copiesOf(file: File, open: File[], stored: File[]) {
  const alike = stored.filter((copy) => sameFile(file, copy)), known = alike.filter((copy) => isKnownCopy(file, copy))
  if (known.length) return known
  if (distinct(alike).length !== 1 || isLinked(alike[0]) || distinct(open.filter((other) => sameFile(file, other))).length !== 1) return []
  // Versions and preview copies know it by this.
  link(alike[0], file)
  return alike
}
/** Finds a copy for every file that cannot be read any more, and says for which there is none. */
export async function findCopies(files: File[], open: File[], stored: () => Promise<File[]>) {
  const lost = await unreadable(files), copies = new Map<File, File>()
  if (lost.length) {
    const all = await stored()
    for (const file of lost) {
      const found = copiesOf(file, open, all), broken = await unreadable(found), copy = found.find((one) => !broken.includes(one))
      if (copy) copies.set(file, copy)
    }
  }
  return { copies, missing: lost.filter((file) => !copies.has(file)) }
}
/** The project with the copies, whose clips get a new address. `addresses` has the new one for each old one. */
export function withCopies(p: Project, copies: Map<File, File>, addresses = new Map<string, string>()): Project {
  if (!filesOf(p).some((file) => copies.has(file))) return p
  const next = replaceFiles(p, (file) => copies.get(file) ?? file) as Project
  return {
    ...next,
    clips: next.clips.map((clip, i) => {
      const { file, url } = p.clips[i]
      if (!file || clip.file === file) return p.clips[i]
      if (!addresses.has(url)) addresses.set(url, URL.createObjectURL(clip.file!))
      return { ...clip, url: addresses.get(url)! }
    }),
  }
}
/** A project file was not made, because files cannot be read any more and have no copy. */
export class MissingOriginals extends Error {}
/** The project for a file of its own, in which every file can be read. Otherwise it throws the reason. With `linked` those are looked at too, but they have no copy. */
export async function forProjectFile(p: Project, linked: boolean): Promise<Project> {
  const { copies, missing } = await findCopies(ownFiles(p), filesOf(p), () => storedFiles(p.id))
  const gone = linked ? await unreadable(filesOf(p).filter((file) => !copies.has(file))) : missing
  if (gone.length) throw new MissingOriginals(notFound(gone))
  return replaceFiles(p, (file) => copies.get(file) ?? file) as Project
}
