import { Eye, EyeOff, Film, Layers, LockKeyhole, LockKeyholeOpen, Music2, Type, Volume2, VolumeX } from 'lucide-react'
import type { Project } from './project'
import type { Track } from './model'
import { patchTrack } from './tracks'

const icons = { main: Film, overlay: Layers, title: Type, caption: Type, audio: Music2 }

export const canHide = ({ kind }: Track) => kind !== 'audio'
export const canMute = ({ kind }: Track) => kind === 'main' || kind === 'overlay' || kind === 'audio'

export function TrackLabel({ p, track, name, edit }: { p: Project; track: Track; name: string; edit: (p: Project) => boolean }) {
  const Icon = icons[track.kind]
  const toggle = (key: 'hidden' | 'muted' | 'locked') => edit(patchTrack(p, track.id, { [key]: !track[key] }))
  return (
    <div role="group" aria-label={name}>
      <Icon size={16} />
      <span title={name}>{name}</span>
      {canHide(track) && (
        <button title={track.hidden ? 'Show track' : 'Hide track'} aria-pressed={!!track.hidden} onClick={() => toggle('hidden')}>
          {track.hidden ? <EyeOff size={14} /> : <Eye size={14} />}
        </button>
      )}
      {canMute(track) && (
        <button title={track.muted ? 'Unmute track' : 'Mute track'} aria-pressed={!!track.muted} onClick={() => toggle('muted')}>
          {track.muted ? <VolumeX size={14} /> : <Volume2 size={14} />}
        </button>
      )}
      <button title={track.locked ? 'Unlock track' : 'Lock track'} aria-pressed={!!track.locked} onClick={() => toggle('locked')}>
        {track.locked ? <LockKeyhole size={14} /> : <LockKeyholeOpen size={14} />}
      </button>
    </div>
  )
}
