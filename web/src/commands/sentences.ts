const outside = 'The time is outside the item or too close to one of its edges.'
const unlock = 'Unlock it in the MattCut window and try again.'

/**
 * Sentences of the editor that name what a person sees there, and what the command line says instead. The editor keeps its own.
 * A * stands for a name, which is $1 on the other side. A lock has a hint too.
 */
export const sentences: [editor: string, commands: string, hint?: string][] = [
  ['Nothing to split at the playhead.', 'Nothing can be split at this time.'],
  ['Place the playhead inside the shot.', outside],
  ['Move the playhead inside the selected item.', outside],
  ['Move the playhead inside the selected shot.', outside],
  ['Turn off the main track magnet to move shots freely.', 'The main track magnet is on, so --by does not move shots of the main track. Use --to or --swap.'],
  ['Choose Cut to beat to sync footage.', 'Beats were found in the music.'],
  [' Use * to mark beats.', ''],
  ['has no video. Add it as sound in Audio.', 'has no video. Import its sound as a WAV or MP3 file.'],
  ['Sample footage replaced. Undo to restore.', 'The sample footage was replaced. Use undo to bring it back.'],
  ['Video track locked. Footage added to Media.', 'The video track is locked, so the footage was added to the media of the project but not to the timeline.'],
  ['Unlock the shot or video track first.', 'The shot or the video track is locked.', unlock],
  ['Unlock later shots before shifting their timing.', 'A later shot is locked, so the timing cannot change.', unlock],
  ['Unlock the video track first.', 'The video track is locked.', unlock],
  ['Unlock the track first.', 'The track is locked.', unlock],
  ['Unlock this item first.', 'This item is locked.', unlock],
  ['Unlock both shots first.', 'One of the two shots is locked.', unlock],
  ['Unlock this shot first.', 'This shot is locked, or the shot that shows this compound clip is.', unlock],
  ['The graphics card was reset during export. Try again.', 'The graphics card was reset during the export. Run the command again.'],
  ['Try a different export setting or browser.', 'Try another --resolution, --encoder or file ending.'],
  ['Could not read “*”. Try reimporting it as an MP4, WebM, JPEG, or PNG.', 'Could not read "$1". Import it again as an MP4, WebM, JPEG or PNG file.'],
  ['Sample is unavailable. Reconnect to include the sample files.', 'The files of the sample could not be loaded, so the project was not saved as a file.'],
]
const rules = sentences.map(([editor, commands, hint]) => ({
  pattern: new RegExp(editor.replace(/[.?+()[\]{}|\\^$]/g, '\\$&').replace('*', '(.+?)'), 'g'), commands, hint,
}))

/** A text for the command line. It can have more around the sentence, such as the number of a step. */
export const inCommands = (text: string) => rules.reduce((now, { pattern, commands }) => now.replace(pattern, commands), text)
/** What to do about it, where the sentence itself does not say so. */
export const hintFor = (text: string) => rules.find(({ pattern, hint }) => hint && text.search(pattern) >= 0)?.hint
