import { footage } from './compounds'
import type { Segment, Visual } from './model'
import { blank, type Media, type Project } from './project'
import { assertEditable } from './editing'
import type { TextCue } from './titles'
import { newTrack } from './tracks'

type Template = {
  id: string
  name: string
  ratio: Project['ratio']
  poster: number
  description: string
  background: string
  lengths: number[]
  visual: Visual
  transition: Project['transition']
  title: Pick<TextCue, 'text' | 'font' | 'size' | 'position' | 'align' | 'backplate'>
  inset?: { start: number; end: number; visual: Visual }
}

export const templates: Template[] = [
  {
    id: 'field-notes',
    name: 'Field Notes',
    ratio: '16:9',
    poster: 1,
    description: 'Travel recap',
    background: '#161816',
    lengths: [4, 3, 5],
    visual: { filter: 'warm' },
    transition: 'dissolve',
    title: { text: 'Field Notes', font: 'Serif', size: 11, position: 'bottom', align: 'left' },
  },
  {
    id: 'quick-take',
    name: 'Quick Take',
    ratio: '9:16',
    poster: 4,
    description: 'Vertical montage',
    background: '#111212',
    lengths: [2, 1.5, 1.5, 3],
    visual: { fit: 'fill', contrast: 1.1, saturation: 1.13 },
    transition: 'cut',
    title: {
      text: 'Quick Take',
      font: 'Sans',
      size: 9,
      position: 'middle',
      align: 'center',
      backplate: true,
    },
  },
  {
    id: 'two-views',
    name: 'Two Views',
    ratio: '1:1',
    poster: 2,
    description: 'Picture-in-picture',
    background: '#151612',
    lengths: [4, 6],
    visual: { filter: 'mono' },
    transition: 'cut',
    title: { text: 'Two Views', font: 'Mono', size: 7, position: 'bottom', align: 'left' },
    inset: { start: 1, end: 9, visual: { x: 0.23, y: -0.24, scale: 0.4, fit: 'fit' } },
  },
]

export const templateDuration = (template: Template) =>
  template.lengths.reduce((total, length) => total + length, 0)

export function createTemplate(
  template: Template,
  source: Pick<Project, 'clips'> & Partial<Pick<Project, 'song'>>,
): Project {
  const clips = footage(source).filter((clip) => !clip.offline)
  if (!clips.length) throw Error('Import a video or photo first, or choose sample footage.')

  const project = blank()
  const slotId = (index: number) => `template:${template.id}:${index + 1}`
  let start = 0
  const segments: Segment[] = template.lengths.map((length, index) => {
    const segment = {
      id: slotId(index),
      clipId: clips[index % clips.length].id,
      offset: 0,
      start,
      end: start + length,
      locked: false,
      visual: { ...template.visual },
    }
    start = segment.end
    return segment
  })
  const inset = template.inset
  const insetTrack = newTrack('overlay')
  const titleTrack = newTrack('title')
  const overlays: Segment[] = inset
    ? [
        {
          ...inset,
          visual: { ...inset.visual },
          id: slotId(segments.length),
          clipId: clips[segments.length % clips.length].id,
          offset: 0,
          locked: false,
          track: insetTrack.id,
        },
      ]
    : []
  return {
    ...project,
    name: template.name,
    ratio: template.ratio,
    transition: template.transition,
    background: template.background,
    clips,
    duration: start,
    segments,
    overlays,
    tracks: [...project.tracks, ...(inset ? [insetTrack] : []), titleTrack],
    song: source.song ?? null,
    texts: [
      {
        id: `${project.id}:title`,
        kind: 'title',
        track: titleTrack.id,
        start: 0,
        end: segments[0].end,
        ...template.title,
      },
    ],
  }
}

export function templateSlots(p: Project) {
  return [p.segments, p.overlays ?? []].flatMap((segments, layer) =>
    segments.flatMap((segment) => {
      const match = /^template:([a-z-]+):([1-9]\d*)$/.exec(segment.id)
      if (!match || !templates.some((template) => template.id === match[1])) return []
      const clip = p.clips.find((item) => item.id === segment.clipId)
      if (!clip) return []
      return [{ segment, clip, label: layer ? 'Picture-in-picture' : `Shot ${match[2]}` }]
    }),
  )
}

export function replaceTemplateSlot(p: Project, id: string, media: Media): Project {
  const slot = templateSlots(p).find(({ segment }) => segment.id === id)
  if (!slot) throw Error('This template slot is no longer on the timeline.')
  assertEditable(p, slot.segment)
  const existing = p.clips.find((clip) => clip.id === media.id)
  if (existing && existing !== media) throw Error('This file could not be added. Choose it again.')
  const track = p.segments.includes(slot.segment) ? 'segments' : 'overlays'
  return {
    ...p,
    [track]: p[track]!.map((segment) =>
      segment === slot.segment ? { ...segment, clipId: media.id, offset: 0 } : segment,
    ),
    clips: existing ? p.clips : [...p.clips, media],
  }
}
