import type { CaptionView, TextCue } from './titles'

// The active cue with the furthest end covers all intersections that are
// still possible. Track both sides so a later correction can target either.
export function captionReview(cues: TextCue[]) {
  const overlaps = new Set<string>(),
    fillers = new Set<string>(),
    stale = new Set<string>()
  let longest: TextCue | undefined
  for (const cue of cues.filter((c) => c.kind === 'caption').sort((a, b) => a.start - b.start)) {
    if (longest && cue.start < longest.end) {
      overlaps.add(cue.id)
      overlaps.add(longest.id)
    }
    if (!longest || cue.end > longest.end) longest = cue
    if (/(?:^|[^\p{L}\p{N}])(?:uh+|um+|erm+|hmm+|uhm+)(?=$|[^\p{L}\p{N}])/iu.test(cue.text))
      fillers.add(cue.id)
    if (cue.translation && cue.translation.source !== cue.text) stale.add(cue.id)
  }
  return { overlaps, fillers, stale }
}

export function labelSpeakers(cues: TextCue[], groups: number[]) {
  if (groups.length !== cues.length || !groups.some((n) => n > 0))
    throw Error('No distinct speech found. Check the audio source and cue times.')
  return cues.map((cue, i) => ({
    ...cue,
    speaker: groups[i] > 0 ? 'Speaker ' + groups[i] : undefined,
    hideSpeaker: false,
  }))
}

export function translatedCues(
  cues: TextCue[],
  result: string[],
  from: string,
  to: string,
  view: CaptionView,
): TextCue[] {
  let i = 0
  const updated = cues.map((cue) => {
    if (cue.kind !== 'caption' || !cue.text.trim()) return cue
    const text = result[i++]?.trim()
    if (!text) throw Error('A line could not be translated. Check the source language and retry.')
    return { ...cue, language: from, translation: { text, language: to, source: cue.text, view } }
  })
  if (i !== result.length) throw Error('Translation count did not match the captions.')
  return updated
}

export function renameSpeaker(cues: TextCue[], old: string, name: string) {
  return cues.map((c) =>
    c.kind === 'caption' && c.speaker === old ? { ...c, speaker: name.trim() || undefined } : c,
  )
}
