import type { TestInfo } from '@playwright/test'
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { copyFileSync, existsSync, mkdirSync, readdirSync, readFileSync, statSync, utimesSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { shells, strangeName } from '../../desktop/test/shells.cjs'
import { root } from '../paths'
import { layers, pack, shot, small, tone } from '../project'
import { expect, fixture, frameBytes, probe, type Draft } from '../studio'
import type { DesktopStudio } from './app'
import { alive, commandPage, hidden, lines, Terminal, test } from './terminal'

test.setTimeout(180_000)

const ok = <T extends { code: number }>(answer: T) => {
  expect(answer).toMatchObject({ code: 0 })
  return answer
}
const hash = (file: string) => createHash('sha256').update(readFileSync(file)).digest('hex')
/** A folder for the files of a test, whose name a shell could read as code. */
function folderOf(info: TestInfo) {
  const folder = join(info.outputPath(), strangeName)
  mkdirSync(folder, { recursive: true })
  return folder
}
/** One command from a folder, with its answer as an object. */
async function ask(t: Terminal, cwd: string, ...words: string[]) {
  const { code, stdout, stderr } = await t.run([...words, '--json'], { cwd })
  return { code, stderr: lines(stderr), ...JSON.parse(stdout) } as { code: number; stderr: string; project: { id: string; name: string }; revision: number; result: Draft; notes: string[]; message: string; hint?: string; problems?: string[]; cause?: string }
}
const make = async (t: Terminal, name = 'Made') => ok(await t.ask('project', 'new', name)).project.id
const state = async (t: Terminal, id: string) => ok(await t.ask('state', '--project', id)).result
/** Loads a project file and gives the id. */
async function load(t: Terminal, folder: string, data: Buffer) {
  writeFileSync(join(folder, 'made.mattcut'), data)
  return ok(await ask(t, folder, 'project', 'load', 'made.mattcut')).project.id
}
/** Ten seconds in full size, so that an export can be stopped in the middle. */
const long = () => layers({ resolution: 2160, fps: 60 })
/** Forty seconds, so that an export goes on for much longer than another one waits for it. */
const longer = () => layers({ resolution: 2160, fps: 60, segments: [shot('m1', 'clip', 0, 3), shot('m2', 'quad', 3, 6), shot('m3', 'brown', 6, 40)] })
/** Runs a script in the hidden page, which stands beside the window. */
const inHidden = <T>(s: DesktopStudio, script: string) => s.app.evaluate(({ BrowserWindow }, [url, code]) =>
  BrowserWindow.getAllWindows().find((one) => one.webContents.getURL() === url)!.webContents.executeJavaScript(code), [commandPage, script]) as Promise<T>

/** The mean difference of two pictures, which export-worker.spec.ts allows to be 6. */
function difference(one: Buffer, other: Buffer) {
  expect(one.length).toBe(other.length)
  let sum = 0
  for (let i = 0; i < one.length; i++) sum += Math.abs(one[i] - other[i])
  return sum / one.length
}
const frameCount = (file: string) => Number(execFileSync('ffprobe', ['-v', 'error', '-count_frames', '-select_streams', 'v', '-show_entries', 'stream=nb_read_frames', '-of', 'csv=p=0', file]).toString().trim().replace(/,$/, ''))
/** The time of the first sample that can be heard. */
function soundStart(file: string) {
  const raw = execFileSync('ffmpeg', ['-v', 'error', '-i', file, '-ac', '1', '-ar', '48000', '-f', 'f32le', 'pipe:1'], { maxBuffer: 64 * 1024 * 1024 })
  const samples = new Float32Array(raw.buffer.slice(raw.byteOffset, raw.byteOffset + raw.byteLength - (raw.byteLength % 4))), first = samples.findIndex((value) => Math.abs(value) > 0.01)
  expect(first).toBeGreaterThanOrEqual(0)
  return first / 48000
}

for (const shell of shells)
  test(`[CLI-33] files are imported by paths of the folder of the command, from ${shell}`, async ({ terminal: t }, info) => {
    const folder = folderOf(info), id = await make(t)
    copyFileSync(fixture('clip.mp4'), join(folder, '测试 视频 clip.mp4'))
    copyFileSync(fixture('quad.png'), join(folder, "it's $(exit 9) & 100%.png"))
    copyFileSync(fixture('beats.wav'), join(folder, 'beats.wav'))
    // Longer than 200 characters, and still short enough for a program without long paths.
    const deep = join(folder, 'd'.repeat(Math.max(1, 215 - join(folder, 'brown.png').length)))
    mkdirSync(deep)
    copyFileSync(fixture('brown.png'), join(deep, 'brown.png'))
    expect(join(deep, 'brown.png').length).toBeGreaterThan(200)
    const { code, stdout } = await t.run(['import', '测试 视频 clip.mp4', "./it's $(exit 9) & 100%.png", 'beats.wav', join(deep, 'brown.png'), '--project', id, '--json'], { shell, cwd: folder })
    expect([code, JSON.parse(stdout).notes]).toEqual([0, ['Beats were found in the music.']])
    const { media, tracks, music, duration } = await state(t, id)
    expect(media.map(({ name }: Draft) => name)).toEqual(['测试 视频 clip.mp4', "it's $(exit 9) & 100%.png", 'brown.png'])
    expect([tracks.find(({ kind }: Draft) => kind === 'main').items.length, music.name, duration > 3]).toEqual([3, 'beats.wav', true])
    ok(await t.ask('undo', '--project', id))
    expect((await state(t, id)).media).toEqual([])
    expect(t.state().windows).toEqual([hidden])
  })

test('[CLI-34] one good and two bad files change nothing, and both are named, in a run too', async ({ terminal: t }, info) => {
  const folder = folderOf(info), id = await make(t)
  copyFileSync(fixture('clip.mp4'), join(folder, 'good.mp4'))
  writeFileSync(join(folder, '坏 file.mp4'), 'This is not a video.')
  mkdirSync(join(folder, 'sub'))
  const problems = [expect.stringMatching(/^坏 file\.mp4 is .+\.$/), 'none.mp4 does not exist.'], files = ['坏 file.mp4', 'good.mp4', 'none.mp4']
  const bad = await ask(t, folder, 'import', ...files, '--project', id)
  expect([bad.code, bad.problems, bad.message]).toEqual([5, problems, bad.problems!.join(' ')])
  writeFileSync(join(folder, 'steps.json'), JSON.stringify([{ command: 'project set', fps: 25 }, { command: 'import', files }, { command: 'import', files: ['later.mp4'] }]))
  const run = await ask(t, folder, 'run', 'steps.json', '--project', id)
  expect([run.code, run.problems, run.message]).toEqual([5, problems, 'Step 2 (import): ' + run.problems!.join(' ')])
  expect(await state(t, id)).toMatchObject({ revision: 0, fps: 30, media: [] })
  expect((await t.ask('undo', '--project', id)).message).toBe('Nothing to undo.')
  const refused = async (...words: string[]) => {
    const { code, message } = await ask(t, folder, 'import', ...words, '--project', id)
    return [code, message]
  }
  expect(await refused('sub')).toEqual([5, 'sub is a folder.'])
  expect(await refused('a.mp3', 'b.wav')).toEqual([2, 'Name one music file. A project has one soundtrack.'])
  expect(await refused('a.mattcut')).toEqual([2, 'Use mattcut project load for a MattCut project file.'])
})

test('[CLI-35] a run imports files and works on with them, as one step', async ({ terminal: t }, info) => {
  const folder = folderOf(info), id = await make(t)
  copyFileSync(fixture('clip.mp4'), join(folder, 'my clip.mp4'))
  const steps = [{ command: 'import', files: 'my clip.mp4', as: 'shot' }, { command: 'split', item: '$shot', at: 1, as: 'rest' }, { command: 'delete', item: '$rest' }]
  writeFileSync(join(folder, 'steps 中.json'), JSON.stringify(steps))
  ok(await ask(t, folder, 'run', 'steps 中.json', '--project', id))
  expect(await state(t, id)).toMatchObject({ duration: 1, revision: 1 })
  ok(await t.ask('undo', '--project', id))
  expect(await state(t, id)).toMatchObject({ duration: 0, media: [] })
  const { code } = await t.run(['run', '-', '--project', id], { cwd: folder, input: JSON.stringify(steps) })
  expect([code, (await state(t, id)).duration]).toEqual([0, 1])
})

test('[CLI-36] files reach the project in the window, and never while a debugger is attached', async ({ app: s }, info) => {
  const t = new Terminal(s.profile), folder = folderOf(info)
  await s.start('quad.png')
  copyFileSync(fixture('clip.mp4'), join(folder, 'clip 中.mp4'))
  const debug = (act: 'attach' | 'detach') => s.app.evaluate(({ BrowserWindow }, act) => {
    const { webContents } = BrowserWindow.getAllWindows().find((one) => one.isVisible())!
    webContents.debugger[act]()
  }, act)
  const attached = () => s.app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().map(({ webContents }) => webContents.debugger.isAttached()))
  await debug('attach')
  const refused = await ask(t, folder, 'import', 'clip 中.mp4', '--project', 'current')
  expect([refused.code, refused.message, refused.hint]).toEqual([4, 'The developer tools of MattCut are open, so it cannot read files.', 'Close them and try again.'])
  await expect(s.shots).toHaveCount(1)
  await debug('detach')
  ok(await ask(t, folder, 'import', 'clip 中.mp4', '--project', 'current'))
  await expect(s.shots).toHaveCount(2)
  expect(new Set(await attached())).toEqual(new Set([false]))
  expect((await ask(t, folder, 'import', 'none.mp4', '--project', 'current')).code).toBe(5)
  expect(new Set(await attached())).toEqual(new Set([false]))
  await expect(s.page.locator('input[id^="mattcut-"]')).toHaveCount(0)
})

test('[CLI-37] a frame is the picture of the exported video at that time', async ({ terminal: t }, info) => {
  const folder = folderOf(info), id = await load(t, folder, layers())
  const { result } = ok(await ask(t, folder, 'export', '--project', id, '--out', '影片 one.mp4', '--quality', 'high'))
  expect(result.path).toBe(join(folder, '影片 one.mp4'))
  // The picture stands still at the last two times. The frames beside the right one differ there only by the noise of the encoder.
  for (const [at, name, still] of [['0', 'first 帧.png'], ['1.5', 'b.PNG'], ['0:02.9', 'c.jpg'], ['5.234', 'd.png', true], ['9.999', 'last.jpg', true]] as [string, string, boolean?][]) {
    const frame = ok(await ask(t, folder, 'frame', '--project', id, '--at', at, '--out', name)), file = join(folder, name)
    expect(frame.result).toMatchObject({ path: file, width: 1280, height: 720 })
    const index = Math.min(Math.floor((Number(at.replace('0:0', '')) + 0.0005) * 30), 299)
    // ffmpeg gives the first frame that is not before the time.
    const picture = frameBytes(file), to = (frame: number) => difference(picture, frameBytes(result.path, Math.max(0, frame - 0.25) / 30)), own = to(index)
    expect(own, at).toBeLessThanOrEqual(6)
    for (const beside of [index - 1, index + 1].filter((frame) => frame >= 0 && frame < 300)) {
      if (still) expect(own, `${at}, frame ${beside}`).toBeLessThanOrEqual(to(beside) + 0.01)
      else expect(own, `${at}, frame ${beside}`).toBeLessThan(to(beside))
    }
  }
  ok(await ask(t, folder, 'frame', '--project', id, '--at', '1', '--out', 'small.png', '--resolution', '480'))
  expect(probe(join(folder, 'small.png'))).toMatchObject({ height: 480 })
  const late = await ask(t, folder, 'frame', '--project', id, '--at', '10', '--out', 'late.png')
  expect([late.code, late.message, existsSync(join(folder, 'late.png'))]).toEqual([1, 'The project ends at 10 s.', false])
  const empty = await ask(t, folder, 'frame', '--project', await make(t, 'Empty'), '--at', '0', '--out', 'late.png')
  expect([empty.code, empty.message, empty.hint]).toEqual([1, 'The project is empty.', 'Import a file first.'])
  expect(t.state().windows).toEqual([hidden])
})

test('[CLI-38] an export by command and one by the button are the same video and the same sound', async ({ app: s }, info) => {
  const t = new Terminal(s.profile), folder = folderOf(info), id = await load(t, folder, layers({ audio: [tone('late', 0.5, 2.5, { track: 'a1' })] }))
  const { result } = ok(await ask(t, folder, 'export', '--project', id, '--out', 'command.mp4'))
  ok(await ask(t, folder, 'export', '--project', id, '--out', 'command.wav'))
  ok(await t.ask('project', 'open', '--project', id))
  const button = (await s.exportVideo()).path, wav = (await s.download(() => s.click('Save audio as WAV')).catch(async () => {
    // The finished video stands in the place of the button.
    await s.dialog('Export video').getByTitle('Close').click()
    await s.click('Export')
    return s.download(() => s.click('Save audio as WAV'))
  })).path
  const [mine, theirs] = [probe(result.path), probe(button)]
  expect(mine).toMatchObject({ width: theirs.width, height: theirs.height, fps: theirs.fps, video: theirs.video, audio: theirs.audio })
  expect(Math.abs(mine.duration - theirs.duration)).toBeLessThan(0.001)
  expect(frameCount(result.path)).toBe(frameCount(button))
  for (const time of [0.1, 2, 4.5, 6.5, 9.5]) expect(difference(frameBytes(result.path, time), frameBytes(button, time)), String(time)).toBeLessThanOrEqual(6)
  expect(Math.abs(soundStart(result.path) - soundStart(button))).toBeLessThanOrEqual(1 / 30)
  expect(hash(join(folder, 'command.wav'))).toBe(hash(wav))
  expect(result).toMatchObject({ duration: 10, width: 1280, height: 720, fps: 30, bytes: statSync(result.path).size })
})

test('[CLI-39] the ending decides the format, and the progress goes to standard error', async ({ terminal: t }, info) => {
  const folder = folderOf(info), id = await make(t)
  copyFileSync(fixture('clip.mp4'), join(folder, 'clip.mp4'))
  ok(await ask(t, folder, 'import', 'clip.mp4', '--project', id))
  for (const [name, video, audio] of [['a.mov', 'h264', 'aac'], ['a.WEBM', 'vp9', 'opus']]) {
    const answer = ok(await ask(t, folder, 'export', '--project', id, '--out', name, '--resolution', '480', '--encoder', 'processor'))
    expect(answer.stderr).toBe([10, 20, 30, 40, 50, 60, 70, 80, 90, 100].map((part) => `Export ${part} %\n`).join(''))
    expect(probe(join(folder, name))).toMatchObject({ video, audio, height: 480 })
  }
  const text = await t.run(['export', '--project', id, '--out', 'a.wav'], { cwd: folder })
  expect([text.code, text.stderr]).toEqual([0, ''])
  expect(lines(text.stdout)).toBe(`Saved ${join(folder, 'a.wav')}\n3 s, 1 MB\n`)
  expect(probe(join(folder, 'a.wav')).audio).toBe('pcm_s16le')
})

test('[CLI-40] a project is saved as a file and loaded as a new one, also over a long path', async ({ terminal: t }, info) => {
  const folder = folderOf(info), id = await load(t, folder, layers()), deep = join(folder, '深'.repeat(Math.max(1, 210 - folder.length - 10)))
  mkdirSync(deep)
  const file = join(deep, 'a b.mattcut')
  expect(file.length).toBeGreaterThan(200)
  const saved = ok(await ask(t, folder, 'project', 'save', '--project', id, '--out', file))
  expect(saved.result).toEqual({ path: file, bytes: statSync(file).size })
  const loaded = ok(await ask(t, folder, 'project', 'load', file)).project
  expect([loaded.id === id, loaded.name]).toEqual([false, 'Layers'])
  const [before, after] = [await state(t, id), await state(t, loaded.id)]
  expect({ ...after, id: '', revision: 0 }).toEqual({ ...before, id: '', revision: 0 })
  for (const [one, name] of [[id, 'a.png'], [loaded.id, 'b.png']]) ok(await ask(t, folder, 'frame', '--project', one, '--at', '1', '--out', name))
  expect(difference(frameBytes(join(folder, 'a.png')), frameBytes(join(folder, 'b.png')))).toBeLessThan(0.01)
  writeFileSync(join(folder, 'bad.mattcut'), 'nothing')
  const count = (await t.ask('projects')).result.projects.length, bad = await ask(t, folder, 'project', 'load', 'bad.mattcut')
  expect([bad.code, (await t.ask('projects')).result.projects.length]).toEqual([5, count])
})

test('[CLI-41] an existing file stays unless --overwrite is there, and no folder is made', async ({ terminal: t }, info) => {
  const folder = folderOf(info), id = await load(t, folder, layers()), at = (name: string) => join(folder, name)
  for (const [command, name] of [[['frame', '--at', '1'], 'a.png'], [['export'], 'a.wav'], [['export', '--resolution', '480'], 'a.mp4'], [['project', 'save'], 'a.mattcut']] as [string[], string][]) {
    writeFileSync(at(name), 'mine')
    const write = (out: string, ...more: string[]) => ask(t, folder, ...command, '--project', id, '--out', out, ...more)
    const refused = await write(name)
    expect([refused.code, refused.message, refused.hint, refused.stderr.includes('Export'), readFileSync(at(name), 'utf8')]).toEqual([5, `${name} exists already.`, 'Add --overwrite to replace it.', false, 'mine'])
    ok(await write(name, '--overwrite'))
    expect(statSync(at(name)).size).toBeGreaterThan(100)
    const missing = await write('none/' + name)
    expect([missing.code, missing.message, existsSync(at('none'))]).toEqual([5, 'The folder none does not exist.', false])
    mkdirSync(at('x.' + name))
    expect((await write('x.' + name, '--overwrite')).message).toBe(`x.${name} is a folder.`)
  }
  expect(readdirSync(folder).filter((name) => name.endsWith('part'))).toEqual([])
})

/** The folder with an older film.mp4, and a look at whether a stopped export left it alone. */
function guarded(folder: string) {
  const target = join(folder, 'film.mp4')
  copyFileSync(fixture('clip.mp4'), target)
  const before = hash(target), names = readdirSync(folder).sort()
  return () => {
    expect(hash(target)).toBe(before)
    expect(readdirSync(folder).sort()).toEqual(names)
  }
}

test('[CLI-42] a client that is stopped in the middle of an export leaves no file and no change', async ({ terminal: t }, info) => {
  const folder = folderOf(info), id = await load(t, folder, long()), before = await state(t, id), untouched = guarded(folder)
  for (const words of [['--out', 'film.mp4', '--overwrite'], ['--out', 'new.mp4']]) {
    const running = t.start(['export', '--project', id, ...words], folder)
    await running.reached(10)
    running.kill()
    await running.ended
    // The next export only begins when the stopped one is over.
    ok(await ask(t, folder, 'export', '--project', id, '--out', '../after.wav', '--overwrite'))
    untouched()
  }
  expect(await state(t, id)).toEqual(before)
})

test('[CLI-43] an export or a write that fails leaves no file, and the next one works', async ({ app: s }, info) => {
  const t = new Terminal(s.profile), folder = folderOf(info), id = await load(t, folder, layers()), untouched = guarded(folder)
  const film = (...more: string[]) => ask(t, folder, 'export', '--project', id, '--out', 'film.mp4', '--resolution', '480', '--overwrite', ...more)
  await inHidden(s, `(() => {
    const { postMessage } = Worker.prototype
    Worker.prototype.postMessage = function (message, ...rest) {
      if (message.type === 'start') this.addEventListener('message', ({ data }) => {
        if (data.type === 'progress' && data.value > 0.3) this.onmessage({ data: { type: 'error', message: 'Made up.' } })
      })
      return postMessage.call(this, message, ...rest)
    }
    window.mend = () => { Worker.prototype.postMessage = postMessage }
  })()`)
  const failed = await film()
  expect([failed.code, failed.message]).toEqual([5, 'Made up.'])
  untouched()
  await inHidden(s, 'window.mend()')
  await s.app.evaluate(({ session }) => { session.defaultSession.once('will-download', (_event, item) => { setImmediate(() => item.cancel()) }) })
  const unwritten = await film()
  expect([unwritten.code, unwritten.message, unwritten.hint]).toEqual([5, 'film.mp4 could not be written.', expect.stringMatching(/^\d+(\.\d)? [MG]B are free on this disk\.$/)])
  untouched()
  ok(await film())
  expect(probe(join(folder, 'film.mp4'))).toMatchObject({ height: 480 })
})

test('[CLI-44] after MattCut was killed during an export the target and the project are as before', async ({ terminal: t }, info) => {
  const folder = folderOf(info), id = await load(t, folder, long())
  ok(await t.ask('project', 'set', '--ratio', '1:1', '--project', id))
  const before = await state(t, id), untouched = guarded(folder), running = t.start(['export', '--project', id, '--out', 'film.mp4', '--overwrite'], folder)
  await running.reached(10)
  const { pid } = t.channel()
  process.kill(pid)
  await expect.poll(() => alive(pid)).toBe(false)
  expect([await running.ended, running.told.text]).toEqual([4, expect.stringContaining('MattCut closed before it answered.')])
  untouched()
  expect(await state(t, id)).toEqual(before)
  const old = join(folder, 'film.mp4.abcdefgh.mattcut-part'), young = join(folder, 'film.mp4.hgfedcba.mattcut-part'), day = 86_400_000
  for (const [file, age] of [[old, day + 60_000], [young, day - 600_000]] as const) {
    writeFileSync(file, 'half')
    utimesSync(file, new Date(Date.now() - age), new Date(Date.now() - age))
  }
  ok(await ask(t, folder, 'frame', '--project', id, '--at', '1', '--out', 'a.png'))
  expect([existsSync(old), existsSync(young)]).toEqual([false, true])
})

test('[CLI-45] opening and closing the window does not disturb a hidden export', async ({ terminal: t }, info) => {
  const folder = folderOf(info), id = await load(t, folder, long()), other = await make(t, 'Other')
  const running = t.start(['export', '--project', id, '--out', 'film.mp4', '--json'], folder), { pid } = t.channel()
  await running.reached(10)
  ok(await t.ask('project', 'open', '--project', other))
  await expect.poll(() => t.state().windows.filter(({ visible }) => visible).length).toBe(1)
  await running.reached(30)
  writeFileSync(join(t.profile, 'close-window'), '')
  await expect.poll(() => t.state().windows.filter(({ visible }) => visible).length).toBe(0)
  expect(await running.ended).toBe(0)
  expect(frameCount(join(folder, 'film.mp4'))).toBe(600)
  await expect.poll(() => alive(pid)).toBe(false)
})

test('[CLI-46] a second export by command waits 5 seconds, and one of the window does not count', async ({ app: s }, info) => {
  const t = new Terminal(s.profile), folder = folderOf(info)
  await s.start('long.mp4')
  const id = await load(t, folder, longer()), running = t.start(['export', '--project', id, '--out', 'film.mp4', '--quality', 'high'], folder)
  await running.reached(10)
  // The window holds its jobs back until the lock is free.
  expect(await s.page.evaluate(async () => (await navigator.locks.query()).pending!.filter(({ name, mode }) => name === 'mattcut-command-export' && mode === 'shared').length)).toBe(1)
  await s.click('Export')
  await s.click('Export video')
  const second = await ask(t, folder, 'export', '--project', id, '--out', 'b.mp4')
  expect([second.code, second.message, existsSync(join(folder, 'b.mp4'))]).toEqual([4, 'Another export is running.', false])
  running.kill()
  await expect(s.dialog('Export video').getByRole('link', { name: /^Download / })).toBeVisible({ timeout: 90_000 })
})

test('[CLI-47] an export is the project as it was saved at the start', async ({ terminal: t }, info) => {
  const folder = folderOf(info), id = await load(t, folder, long()), running = t.start(['export', '--project', id, '--out', 'film.mp4', '--json'], folder)
  await running.reached(10)
  const changed = ok(await t.ask('delete', '--item', 'm2', '--project', id))
  expect(await running.ended).toBe(0)
  const { revision, result } = JSON.parse(running.told.output)
  expect([revision, result.duration, changed.revision]).toEqual([changed.revision - 1, 10, 1])
  expect(Math.abs(probe(join(folder, 'film.mp4')).duration - 10)).toBeLessThan(0.1)
  expect((await state(t, id)).duration).toBeLessThan(10)
})

test('[CLI-48] the window saves its project before a file is written from it', async ({ app: s }, info) => {
  const t = new Terminal(s.profile), folder = folderOf(info)
  await s.start('clip.mp4')
  await s.seek(1)
  await s.page.keyboard.press('b')
  await expect(s.shots).toHaveCount(2)
  await s.shots.last().click()
  await s.page.keyboard.press('Delete')
  const film = ok(await ask(t, folder, 'export', '--project', 'current', '--out', 'film.mp4'))
  expect([film.result.duration, film.revision]).toEqual([1, (await s.draft()).revision])
  await expect(s.shots).toHaveCount(1)
})

for (const [what, code, cause] of [
  ['too little space', 'StorageManager.prototype.estimate = async () => ({ quota: 4_000_000, usage: 3_000_000 })', 'MattCut can still use 1 MB.'],
  ['a write that stores less', 'FileSystemSyncAccessHandle.prototype.write = () => 0', 'A write stored only 0 MB of 1 MB.'],
  ['a full disk', 'FileSystemSyncAccessHandle.prototype.write = () => { throw new DOMException("full", "QuotaExceededError") }', 'The storage was full after 0 MB.'],
])
  test(`[CLI-49] an export without room says how that was found: ${what}`, async ({ app: s }, info) => {
    const t = new Terminal(s.profile), folder = folderOf(info), id = await load(t, folder, layers()), untouched = guarded(folder)
    // Puts the code in front of the export worker.
    await s.app.evaluate(async ({ session }, [code, file, dist]) => {
      const { protocol } = session.defaultSession, assets = await process.mainModule!.require(file).createAssetHandler(dist)
      protocol.unhandle('mattcut')
      protocol.handle('mattcut', async (request) => {
        const response: Response = await assets(request)
        if (!/export-worker-[^/]*\.js$/.test(request.url)) return response
        const headers = new Headers(response.headers)
        headers.delete('Content-Length')
        return new Response(code + ';' + await response.text(), { headers })
      })
    }, [code, join(root, 'desktop/protocol.cjs'), join(root, 'web/dist')])
    const answer = await ask(t, folder, 'export', '--project', id, '--out', 'film.mp4', '--overwrite')
    expect([answer.code, answer.message, answer.cause]).toEqual([5, expect.stringMatching(/^Not enough free space for this export\. It needs about \d+ MB\.$/), cause])
    const text = await t.run(['export', '--project', id, '--out', 'film.mp4', '--overwrite'], { cwd: folder })
    expect(lines(text.stderr)).toMatch(new RegExp(`\nError: Not enough free space for this export\\. It needs about \\d+ MB\\.\n${cause.replaceAll('.', '\\.')}\n$|^Error: Not enough free space for this export\\. It needs about \\d+ MB\\.\n${cause.replaceAll('.', '\\.')}\n$`))
    untouched()
  })

test('[CLI-50] missing sources are named, and sound that cannot be read is a note', async ({ terminal: t }, info) => {
  const folder = folderOf(info), scene = {
    name: 'Lost', ratio: '16:9', transition: 'cut', zoom: false, emphasis: 'all', beats: [], duration: 3, magnet: true, follow: { text: false, audio: false, overlay: false },
    tracks: [{ id: 'main', kind: 'main' }, { id: 'o1', kind: 'overlay' }], segments: [shot('m1', 'lost', 0, 3)], overlays: [shot('o', 'quad', 0, 2, { track: 'o1', ...small(0, 0) })], texts: [],
    options: { every: 4, strongOnly: false, minDuration: 0.2, maxDuration: 8, seed: 0 },
  }
  const id = await load(t, folder, pack({
    formatVersion: 3, scene, song: null, audio: [],
    clips: [{ id: 'lost', index: 0, name: 'lost 片.mp4', poster: 1, duration: 3, width: 1280, height: 720 }, { id: 'quad', index: 1, name: 'quad.png' }],
  }, ['mpeg2.mp4', 'quad.png']))
  for (const words of [['export', '--out', 'a.mp4'], ['frame', '--at', '1', '--out', 'a.png']]) {
    const { code, message, hint } = await ask(t, folder, ...words, '--project', id)
    expect([code, message, hint]).toEqual([5, 'These sources are missing: lost 片.mp4.', 'Open the project in MattCut and relink them in Media.'])
  }
  expect(readdirSync(folder)).toEqual(['made.mattcut'])
})
