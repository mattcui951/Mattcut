import type { Draft } from '../project'
import type { Version } from '../versions'
import { CommandError, findId, type Command } from './command'
import { projectSave } from './output'
import { nameLimit, settings } from './project'
import { short } from './state'

/** A command for the saved projects as a whole. `alone` ones need no --project. */
type LibraryCommand = Command & { alone?: true }
export type Listed = { id: string; name: string; updated: string; open: boolean; original: boolean }

const localTime = (time: string) => {
  const at = new Date(time), two = (value: number) => String(value).padStart(2, '0')
  return `${at.getFullYear()}-${two(at.getMonth() + 1)}-${two(at.getDate())} ${two(at.getHours())}:${two(at.getMinutes())}`
}
/** The answer of projects as text. */
export const projectLines = (projects: Listed[], deleted: boolean) => projects.length
  ? projects.map(({ id, name, updated, open, original }) =>
    [short(id), name.replace(/\s/g, ' ') || 'Untitled edit', localTime(updated), ...(open ? ['open in the window'] : []), ...(original ? ['original'] : [])].join('  ')).join('\n')
  : `There are no ${deleted ? 'deleted ' : ''}projects.`
/** The saved versions as `project versions` answers with them. */
export const listedVersions = (versions: Version[]) => ({ versions: versions.map(({ id, time, why, length }) => ({ id, time: new Date(time).toISOString(), why, length })) })
const versionLines = ({ versions }: ReturnType<typeof listedVersions>) => versions.length
  ? versions.map(({ id, time, why, length }) => [short(id), localTime(time), why === 'command' ? 'before changes by command' : 'before a restore', `${Number(length.toFixed(2))} s`].join('  ')).join('\n')
  : 'There are no saved versions.'
const aboutVersions = [
  'MattCut saves a version before the first change by a command. It saves the next one before a command only when the project was edited in the window in between, or when the newest version is 24 hours old. The newest 3 are kept, for up to 30 days.',
  'To keep a certain state, save it as a file with project save or make a copy with project duplicate.',
]
const preset = Object.values(settings).map((one) => ({ ...one, about: one.about + ' Without it: the setting for new projects.' }))

export const libraryCommands: LibraryCommand[] = [
  {
    name: 'projects', about: 'Lists the projects, newest first.', examples: ['mattcut projects', 'mattcut projects --deleted'], changes: false, alone: true,
    guide: { find: 'Find a project with projects, or make one with project new.' },
    parameters: [{ name: 'deleted', type: 'switch', about: 'Lists the projects in Recently deleted instead.' }],
  },
  {
    name: 'project new', about: 'Makes an empty project with the settings for new projects.', examples: ['mattcut project new "Summer trip"', 'mattcut project new Reel --ratio 9:16'], changes: true, alone: true,
    parameters: [{ name: 'name', type: 'text', positional: true, needed: true, min: 1, max: nameLimit, about: 'The name of the project.' }, ...preset],
  },
  { name: 'project open', about: 'Opens the project in the MattCut window and shows the window.', examples: ['mattcut project open --project "Summer trip"'], changes: false, parameters: [] },
  { name: 'project duplicate', about: 'Makes a copy of the project, as in the Projects dialog.', examples: ['mattcut project duplicate --project "Summer trip"'], changes: true, parameters: [] },
  projectSave,
  {
    name: 'project load', about: 'Makes a project from a .mattcut file, always as a new project.', examples: ['mattcut project load trip.mattcut'], changes: true, alone: true,
    parameters: [{ name: 'file', type: 'file', positional: true, needed: true, about: 'The .mattcut file.' }],
  },
  {
    name: 'project delete', about: 'Moves the project to Recently deleted.', changes: true,
    details: ['With --for-good it removes one that is there already, and needs --yes.'],
    examples: ['mattcut project delete --project "Summer trip"', 'mattcut project delete --project "Summer trip" --for-good --yes'],
    parameters: [
      { name: 'for-good', type: 'switch', about: 'Removes a project that is in Recently deleted already.' },
      { name: 'yes', type: 'switch', about: 'Confirms --for-good.' },
    ],
    valid({ forGood, yes }) {
      if (forGood && !yes) throw new CommandError(2, 'Deleting for good cannot be undone. Add --yes to do it.')
    },
  },
  {
    name: 'project versions', about: 'Lists the saved versions of a project.', details: aboutVersions, examples: ['mattcut project versions --project "Summer trip"'], changes: false, parameters: [],
    text: versionLines,
  },
  {
    name: 'project restore', about: 'Puts a saved version back.', details: [...aboutVersions, 'The state before a restore is kept as a version too.'], examples: ['mattcut project restore --project "Summer trip" --version a1b2c3d4'], changes: true,
    parameters: [{ name: 'version', type: 'text', needed: true, min: 1, about: 'The version: its id, or the first characters of the id.' }],
  },
  { name: 'project undelete', about: 'Takes the project out of Recently deleted.', examples: ['mattcut project undelete --project "Summer trip"'], changes: true, parameters: [] },
]

/** The saved project for an id, the first characters of one, or an exact name. */
export function findProject(wanted: string, drafts: Draft[], deleted = false): Draft {
  const pool = drafts.filter((draft) => draft.deleted === deleted), named = pool.filter(({ name }) => name === wanted)
  const exact = pool.find(({ id }) => id === wanted)
  if (exact) return exact
  if (named.length > 1) throw new CommandError(2, `Several projects are named "${wanted}".`, named.map(({ id }) => id).join(', '))
  if (named.length) return named[0]
  if (!pool.some(({ id }) => wanted.length >= 4 && id.startsWith(wanted))) throw new CommandError(3, `There is no project "${wanted}".`, 'Use mattcut projects to see them.')
  const id = findId(wanted, pool.map((one) => one.id), 'project')
  return pool.find((one) => one.id === id)!
}
/** The upgraded copy of an original from before an update. */
export const copyOf = ({ id }: Draft, drafts: Draft[]) => drafts.find((one) => one.upgradedFrom === id && !one.deleted)
/** A record that no MattCut writes any more. */
export const isOld = ({ formatVersion }: Draft) => !formatVersion
