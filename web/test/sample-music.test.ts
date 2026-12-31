import assert from 'node:assert/strict'
import { test } from 'node:test'
import type { Beat } from '../src/model'
import { blank, loadSong, recut, uid, type Project } from '../src/project'
import { Session } from '../src/session'
import { sample } from './session-example'

// The import runs as in the browser, with made-up decoders. The music of the sample has 16 bytes for 16 s, and own music 20 for 20 s.
let online = true, loads = 0
const beatsOf = (seconds: number): Beat[] => Array.from({ length: seconds }, (_, i) => ({ time: i + (seconds === 16 ? 0 : 0.3), strength: 1, manual: false }))
Object.assign(globalThis, {
  fetch: async () => {
    if (!online) throw new TypeError('Failed to fetch')
    loads++
    return new Response(new Uint8Array(16))
  },
  OfflineAudioContext: class {
    decodeAudioData = async ({ byteLength: duration }: ArrayBuffer) => ({ duration, numberOfChannels: 1, sampleRate: 1, getChannelData: () => new Float32Array(duration) })
  },
  Worker: class {
    onmessage = (_: unknown) => {}
    postMessage = ({ samples }: { samples: Float32Array }) => queueMicrotask(() =>
      this.onmessage({ data: { analysis: { beats: beatsOf(samples.length), peaks: [], bpm: 60, accents: [], sections: [] } } }))
    terminate() {}
  },
  Image: class { width = 640; height = 360; decode = async () => {} },
  document: { createElement: () => ({ getContext: () => ({ drawImage() {} }), toDataURL: () => 'data:thumb' }) },
})
URL.createObjectURL = () => 'blob:' + uid()
const file = (name: string, type: string) => new File([new Uint8Array(20)], name, { type })

async function openSample() {
  const song = await loadSong(), session = new Session(async () => {}, undefined, async () => [])
  session.open(recut({ ...blank(), name: 'Teton Sunrise', song, clips: sample().clips, beats: song.analysis.beats }))
  return session
}
const edit = (change: (p: Project) => Partial<Project>) => (session: Session) => void session.edit(session.project, { ...session.project, ...change(session.project) })
const addSound = (name = 'own.mp3') => edit(({ audio = [] }) => ({ audio: [...audio, { id: uid(), name, file: file(name, 'audio/mpeg'), start: 1, end: 21, offset: 0, sourceDuration: 20 }] }))
const kinds: [string, (session: Session) => unknown, (session: Session) => void][] = [
  ['an own soundtrack', (session) => session.run('import', { files: [file('own.mp3', 'audio/mpeg')] }), edit(() => ({ musicMix: { volume: 0.4, fadeIn: 1, fadeOut: 2 } }))],
  ['own sound on a track', addSound(), edit(({ audio }) => ({ audio: audio!.map((one) => ({ ...one, start: 2, end: 12, offset: 3, mix: { volume: 0.4 } })) }))],
]
const musicOf = ({ song, musicMix, beats, audio, tracks }: Project) => ({ song: song?.file && song, musicMix, beats: song?.file && beats, audio, tracks })
const importPhoto = (session: Session) => session.run('import', { files: [file('new.png', 'image/png')] })
/** Imports a photo and says whether it took the place of the sample shots. Own music has to stay as it is either way. */
async function replaced(session: Session) {
  const { project: before } = session, { notes } = await importPhoto(session), p = session.project
  assert.deepEqual(musicOf(p), musicOf(before))
  if (notes.some((note) => note.includes('Sample footage replaced'))) {
    assert.deepEqual([p.clips.map(({ name }) => name), p.segments.length, p.name], [['new.png'], 1, 'My edit'])
    if (!before.song?.file) assert.equal(p.song, null)
    return true
  }
  assert.deepEqual([p.name, p.song, p.clips.slice(0, -1), p.segments.slice(0, -1)], [before.name, before.song, before.clips, before.segments])
  assert.equal(p.clips.at(-1)!.name, 'new.png')
  return false
}

test('without the music of the sample nobody can tell, so footage is added, and the next import tries again', async () => {
  const session = await openSample()
  await kinds[0][1](session)
  online = false
  assert.equal(await replaced(session), false)
  online = true
  await session.run('undo')
  assert.equal(await replaced(session), true)
  await session.run('undo')
  const before = loads
  assert.equal(await replaced(session), true)
  assert.equal(loads, before, 'the music of the sample is loaded once')
})

for (const [what, add, adjust] of kinds) {
  test(`own footage replaces the sample shots and keeps ${what}`, async () => {
    const session = await openSample()
    await add(session)
    const { segments } = session.project
    assert.equal(await replaced(session), true)
    const music = musicOf(session.project)
    await session.run('undo')
    assert.deepEqual([session.project.segments, session.project.clips.length, musicOf(session.project)], [segments, 4, music])
    assert.equal(await replaced(session), true)
  })
  test(`${what} that was changed stays exactly as it is, also after the project was opened again`, async () => {
    const session = await openSample()
    await add(session)
    adjust(session)
    const again = new Session(async () => {}, undefined, async () => []), { song, ...rest } = session.project
    again.open({ ...structuredClone({ ...rest, audio: undefined }), audio: rest.audio, song: { ...song!, analysis: structuredClone(song!.analysis) } })
    assert.equal(await replaced(session), true)
    assert.equal(await replaced(again), true)
    // The sound ends after the photo, as in any other project.
    assert.equal(session.project.duration, rest.audio ? 12 : 5)
  })
  const changes: [string, (session: Session) => unknown][] = [
    ['a split', (session) => session.run('split', { item: session.project.segments[0].id, at: 1 })],
    ['a new name', (session) => session.run('project rename', { name: 'My trip' })],
    ['a Beat Cut', (session) => void session.edit(session.project, recut({ ...session.project, options: { ...session.project.options, seed: 1 } }))],
    ['a beat of the person', edit(({ beats }) => ({ beats: [...beats, { time: 15.7, strength: 1, manual: true }] }))],
    ['a beat less', edit(({ beats }) => ({ beats: beats.slice(1) }))],
    ['a marker', edit(() => ({ markers: [2] }))],
    ['another emphasis', edit(() => ({ emphasis: 'strong' }))],
    ['a recorded voice', addSound('Voiceover.webm')],
    ['a muted shot', edit(({ segments }) => ({ segments: segments.map((one, i) => (i ? one : { ...one, mix: { mute: true } })) }))],
  ]
  for (const [change, make] of changes)
    test(`own footage is added to a sample with ${what} and ${change}`, async () => {
      const session = await openSample()
      await add(session)
      await make(session)
      assert.equal(await replaced(session), false)
    })
}
for (const [what, make] of [
  ['muted', edit(() => ({ musicMix: { mute: true } }))],
  ['removed', edit(() => ({ song: null, beats: [] }))],
] as const)
  test(`own footage is added when the music of the sample was ${what} and own sound lies beside it`, async () => {
    const session = await openSample()
    make(session)
    await addSound()(session)
    assert.equal(await replaced(session), false)
  })
test('music and footage of one run of commands follow the same rule', async () => {
  const session = await openSample(), files = { 'own.mp3': file('own.mp3', 'audio/mpeg'), 'new.png': file('new.png', 'image/png') }
  const steps = JSON.stringify(Object.keys(files).map((name) => ({ command: 'import', files: [name] })))
  const { notes } = await session.run('run', { file: new File([steps], 'steps.json') }, 'command', undefined, { read: async (paths) => paths.map((path) => files[path as keyof typeof files]) })
  assert.match(notes.join(' '), /Sample footage replaced/)
  assert.deepEqual([session.project.song?.name, session.project.segments.length, session.project.name], ['own.mp3', 1, 'My edit'])
})
