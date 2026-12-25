import { resolutions } from '../model'
import { defaultsOf, frameRates, jumpLimits, ratios, stillLimits } from '../new-project'
import { CommandError, type Command } from './command'

const undo: Command = {
  name: 'undo', about: 'Takes back the last step.', examples: ['mattcut undo --project current'], parameters: [], changes: true, history: 'undo',
}
const redo: Command = {
  name: 'redo', about: 'Repeats the step that was taken back last.', examples: ['mattcut redo --project current'], parameters: [], changes: true, history: 'redo',
}
export const nameLimit = 80
const rename: Command = {
  name: 'project rename',
  about: 'Renames the project.',
  details: ['Undo does not take a name back.'],
  examples: ['mattcut project rename "Summer trip" --project current'],
  changes: true, unrecorded: true,
  parameters: [{ name: 'name', type: 'text', positional: true, needed: true, min: 1, max: nameLimit, about: 'The new name.' }],
  apply: (p, { name }) => ({ project: { ...p, name } }),
}
const set: Command = {
  name: 'project set',
  about: 'Changes the settings of the project.',
  details: ['All settings of one command are one step.'],
  examples: ['mattcut project set --project current --ratio 9:16 --resolution 1080'],
  changes: true,
  parameters: [
    { name: 'ratio', type: 'choice', choices: ratios, about: 'The shape of the picture.' },
    { name: 'resolution', type: 'choice', choices: resolutions, unit: 'pixels', about: 'The short edge of the picture.' },
    { name: 'fps', type: 'choice', choices: frameRates, unit: 'frames per second', about: 'The frame rate.' },
    { name: 'still-seconds', type: 'number', min: stillLimits.min, max: stillLimits.max, unit: 'seconds', about: 'How long a new picture is shown.' },
    { name: 'frame-step', type: 'number', min: jumpLimits.min, max: jumpLimits.max, whole: true, unit: 'frames', about: 'How far the keys for a frame jump go.' },
  ],
  valid(values) {
    if (!Object.keys(values).length) throw new CommandError(2, 'Give at least one setting.')
  },
  apply(p, values) {
    const now = defaultsOf(p), changed = Object.entries(values).filter(([key, value]) => now[key as keyof typeof now] !== value)
    return { project: changed.length ? { ...p, ...Object.fromEntries(changed) } : p }
  },
}
export const projectCommands = [undo, redo, rename, set]
