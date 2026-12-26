// What a person and a command read about changes that are not saved.
import { distinct } from './same-file'

/** An original and its copy in the browser have all of this in common. Two different files can have it too. */
export const sameFile = (one: File, other: File) =>
  one.name === other.name && one.size === other.size && one.type === other.type && one.lastModified === other.lastModified

/** Lists the first three names, or two and how many more there are. */
export function listed(names: string[], what: string) {
  const all = names.map((name) => `“${name}”`)
  if (all.length > 3) all.splice(2, Infinity, `${all.length - 2} more ${what}`)
  const end = all.pop()
  return all.length ? `${all.join(', ')} and ${end}` : end
}
const namesOf = (files: File[]) => listed(files.map(({ name }) => name), 'files')

export const notSaved = 'Not saved'
const room = 'Free some space, or save the project as a file'
const trying = 'MattCut keeps trying. To be safe, save the project as a file.'
const unsaved = 'Your last changes are not saved.'
/** `text` stands alone. `reason` is for a place that has said already that the changes are not saved. */
export const keepsTrying = { text: `${unsaved} ${trying}`, reason: trying }
export const noSpace = {
  text: `There is not enough free space, so your last changes are not saved. ${room} on another drive.`,
  reason: `There is not enough free space. ${room} on another drive.`,
}
const original = 'There is not enough free space to keep the original of this project.'
export const noSpaceForOriginal = { text: `${original} Your changes are not saved. ${room}.`, reason: `${original} ${room}.` }
export const notDuplicated = 'The project was not duplicated, because your last changes are not saved.'
export const stillNotSaved = (reason: string) => `Still not saved. ${reason}`
export const losesChanges = (name: string, act = 'open another project') => `Your last changes in “${name}” are not saved. If you ${act} now, they are lost.`
/** The question of the desktop app before it closes. */
export const closing = {
  saving: 'Saving your project',
  byItself: 'MattCut closes by itself when everything is saved.',
  failed: unsaved.slice(0, -1),
  lost: 'If you close now, they are lost.',
}

/** The originals of these files cannot be read any more, and MattCut has no copy of them. */
export class MissingFiles extends Error {
  /** The message for a place that has said already that the changes are not saved. */
  readonly reason: string
  constructor(files: File[]) {
    const all = distinct(files), one = all.length === 1
    const gone = `${namesOf(all)} ${one ? 'was' : 'were'} moved, changed or deleted before MattCut could store ${one ? 'it' : 'them'}.`
    super(`${gone} ${unsaved} ${bringBack(one)}`)
    this.reason = `${gone} ${bringBack(one)}`
  }
}
const bringBack = (one: boolean) => (one ? 'Put the file back, or remove it from the project.' : 'Put the files back, or remove them from the project.')
/** Why a project file that needs these files was not made. */
export function notFound(files: File[]) {
  const all = distinct(files)
  return `${namesOf(all)} cannot be found. ${bringBack(all.length === 1)}`
}
export const noProjectFile = (reason: string) => `The project file was not made, because ${reason}`
