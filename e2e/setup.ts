import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { fullBrowsers, trackedFiles } from './full-browser.cjs'
import { earlierApp, fixtures, lastApp, oldApp, releasedApp, root, results, shortPictures, versionOneApp } from './paths'

const ffmpeg = (...args: string[]) => execFileSync('ffmpeg', ['-v', 'error', '-y', ...args], { cwd: fixtures })

// Change this name when the fixtures change, so that they are made again.
const done = 'done-17'

// A 3 second clip with sound: red left half, blue right half and a white bar that moves with time.
const clip = [
  '-f', 'lavfi', '-i', 'color=red:s=640x360:r=30:d=3',
  '-f', 'lavfi', '-i', 'color=blue:s=320x360:r=30:d=3',
  '-f', 'lavfi', '-i', 'color=white:s=20x40:r=30:d=3',
  '-f', 'lavfi', '-i', 'sine=frequency=440:duration=3:sample_rate=48000',
  '-filter_complex', '[0][1]overlay=320:0[a];[a][2]overlay=x=t*200:y=300[v]',
  '-map', '[v]', '-map', '3:a', '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-g', '15',
  '-c:a', 'aac', '-ar', '48000', '-movflags', '+faststart', '-shortest',
]

/** Builds another version from its commit, to exchange drafts and files with. */
function buildApp(commit: string, app: string) {
  if (existsSync(join(app, 'index.html'))) return
  const source = app + '-source'
  rmSync(source, { recursive: true, force: true })
  mkdirSync(source, { recursive: true })
  execFileSync('git', ['archive', '--format=tar', '-o', join(source, 'web.tar'), commit, 'web'], { cwd: root })
  execFileSync('tar', ['-xf', 'web.tar'], { cwd: source })
  symlinkSync(join(root, 'web/node_modules'), join(source, 'web/node_modules'), 'junction')
  execFileSync(process.execPath, [join(root, 'web/node_modules/vite/bin/vite.js'), 'build', '--logLevel', 'error', '--emptyOutDir', '--outDir', app],
    { cwd: join(source, 'web'), stdio: 'inherit' })
}

/** The same with its desktop part, whose modules are those of this version. */
function buildDesktop(commit: string, app: string) {
  buildApp(commit, join(app, 'web/dist'))
  if (existsSync(join(app, 'desktop/main.cjs'))) return
  execFileSync('git', ['archive', '--format=tar', '-o', join(app, 'desktop.tar'), commit, 'desktop'], { cwd: root })
  execFileSync('tar', ['-xf', 'desktop.tar'], { cwd: app })
  symlinkSync(join(root, 'desktop/node_modules'), join(app, 'desktop/node_modules'), 'junction')
}

export default function setup() {
  const found = fullBrowsers(trackedFiles())
  if (found.length) throw new Error('These lines start a full browser, which can lock the Windows account:\n' + found.join('\n'))
  if (!process.env.E2E_RUN) rmSync(join(results, 'controls'), { recursive: true, force: true })
  mkdirSync(join(results, 'controls'), { recursive: true })
  mkdirSync(fixtures, { recursive: true })
  // MattCut 1.2.0, which must not find the projects of newer versions.
  buildApp('814b416', releasedApp)
  // The last version before tracks, whose drafts and files the new version has to open unchanged.
  // All old versions import the Fontsource package of IBM Plex Mono, which web no longer has. They find it in e2e/node_modules.
  buildApp('8324854', oldApp)
  // The last version whose drafts have no revision.
  buildApp('d121b45', lastApp)
  // The last version whose rendered parts have version 1.
  buildApp('bdc42c8', versionOneApp)
  // The last version without commands and versions.
  buildDesktop('72374bc', earlierApp)
  if (existsSync(join(fixtures, done))) return
  mkdirSync(join(fixtures, 'folder', 'nested'), { recursive: true })
  mkdirSync(join(fixtures, 'folder', '.hidden'), { recursive: true })

  ffmpeg(...clip, 'clip.mp4')
  ffmpeg(...clip, '测试 视频 clip.mp4')
  // Ten seconds in full HD, for tests that need an export to last.
  ffmpeg('-f', 'lavfi', '-i', 'testsrc2=s=1920x1080:r=30:d=10', '-f', 'lavfi', '-i', 'sine=frequency=440:duration=10:sample_rate=48000',
    '-c:v', 'libx264', '-preset', 'veryfast', '-pix_fmt', 'yuv420p', '-c:a', 'aac', 'long.mp4')
  writeFileSync(join(fixtures, 'drawing.svg'),
    '<svg xmlns="http://www.w3.org/2000/svg" width="640" height="360"><rect width="640" height="360" fill="#20c040"/></svg>')
  // Recorded sideways with rotation metadata, as phones do. Shown upright, red is at the top and blue at the bottom.
  ffmpeg('-display_rotation', '-90', '-i', 'clip.mp4', '-c', 'copy', 'phone.mp4')
  ffmpeg('-f', 'lavfi', '-i', 'color=green:s=640x360:r=30:d=3', '-c:v', 'libx264', '-pix_fmt', 'yuv420p', 'silent.mp4')
  // Clips whose first picture has a colour of its own, to tell a file that begins again from one that goes on.
  const begins = (first: string, rest: string, seconds: number) =>
    ['-f', 'lavfi', '-i', `color=${rest}:s=640x360:r=30:d=${seconds}`, '-vf', `drawbox=c=${first}:t=fill:enable='eq(n,0)'`, '-c:v', 'libx264', '-pix_fmt', 'yuv420p']
  ffmpeg('-f', 'lavfi', '-i', 'sine=frequency=440:duration=0.9:sample_rate=48000', ...begins('red', 'blue', 0.9), '-c:a', 'pcm_s16le', 'begins tone.mov')
  ffmpeg(...begins('yellow', 'green', 0.9), 'begins silent.mp4')
  ffmpeg(...begins('red', 'blue', 2), 'begins 2s.mp4')
  // Two seconds of picture and sound for one picture longer, so that the file is stored as 2.033333 s: a third of a millionth short of picture 61.
  ffmpeg('-f', 'lavfi', '-i', 'color=red:s=640x360:r=30:d=2', '-f', 'lavfi', '-i', 'sine=frequency=440:sample_rate=48000', '-af', 'atrim=end_sample=97600', '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-c:a', 'pcm_s16le', 'sound one picture longer.mov')
  // Red for one second, then blue: a source time a hair before 1 s gives a picture of the other colour.
  ffmpeg('-f', 'lavfi', '-i', 'color=blue:s=640x360:r=30:d=4', '-vf', "drawbox=c=red:t=fill:enable='lt(n,30)'", '-c:v', 'libx264', '-pix_fmt', 'yuv420p', 'turns at 1s.mp4')
  // Quadrants: red, green / blue, yellow. Each transform moves a known colour to a known place.
  ffmpeg('-f', 'lavfi', '-i', 'color=red:s=640x360:d=1', '-vf',
    'drawbox=x=320:y=0:w=320:h=180:color=0x00ff00:t=fill,drawbox=x=0:y=180:w=320:h=180:color=blue:t=fill,drawbox=x=320:y=180:w=320:h=180:color=yellow:t=fill',
    '-frames:v', '1', 'quad.png')
  ffmpeg('-f', 'lavfi', '-i', 'color=0x804020:s=640x360:d=1', '-frames:v', '1', 'brown.png')
  ffmpeg('-f', 'lavfi', '-i', 'color=0x20c0c0:s=360x360:d=1', '-frames:v', '1', 'folder/shot 10.png')
  ffmpeg('-f', 'lavfi', '-i', 'color=0x20c0c0:s=360x360:d=1', '-frames:v', '1', 'folder/shot 9.png')
  ffmpeg('-f', 'lavfi', '-i', 'color=0xc020c0:s=360x360:d=1', '-frames:v', '1', 'folder/nested/shot 2.png')
  ffmpeg('-f', 'lavfi', '-i', 'color=black:s=64x64:d=1', '-frames:v', '1', 'folder/.hidden/secret.png')
  flashes()
  spoken()
  // Kick on every half second (120 BPM) for beat detection, 8 seconds long.
  ffmpeg('-f', 'lavfi', '-i', 'aevalsrc=0.9*sin(2*PI*70*t)*exp(-18*mod(t\\,0.5)):d=8:s=44100', '-ac', '2', 'beats.wav')
  ffmpeg('-f', 'lavfi', '-i', 'sine=frequency=660:duration=2:sample_rate=48000', 'tone.wav')
  ffmpeg('-f', 'lavfi', '-i', 'sine=frequency=330:duration=2:sample_rate=48000', 'other tone.wav')

  // Six hard cuts at the frames 45, 105, 145, 195, 240 and 300. A fast pan fills 195 to 240, a camera flash starts at 270
  // and a cross-fade runs from 330 to 345.
  const demo = (n: number) => ['-i', join(root, `web/public/demo/${n}.mp4`)]
  const scene = (input: number, frames: number, more = '') => `[${input}:v]scale=640:360,${more}trim=end_frame=${frames},setpts=PTS-STARTPTS,settb=1/30,fps=30`
  ffmpeg(...demo(1), ...demo(2), ...demo(3), ...demo(4), ...demo(1), ...demo(2), ...demo(3), ...demo(4), '-filter_complex', [
    scene(0, 45) + '[a]', scene(1, 60) + '[b]', scene(2, 40) + '[c]', scene(3, 50) + '[d]',
    '[4:v]scale=2560:1440,crop=640:360:x=n*40:y=500,trim=end_frame=45,setpts=PTS-STARTPTS,settb=1/30,fps=30[e]',
    scene(5, 60, [[30, 0.95], [31, 0.7], [32, 0.35]].map(([n, by]) => `drawbox=color=white@${by}:t=fill:enable='eq(n,${n})',`).join('')) + '[f]',
    scene(6, 45) + '[g]', scene(7, 45) + '[h]', '[g][h]xfade=transition=fade:duration=0.5:offset=1[i]',
    '[a][b][c][d][e][f][i]concat=n=7:v=1:a=0,format=yuv420p[v]',
  ].join(';'), '-map', '[v]', '-r', '30', '-c:v', 'libx264', 'scenes.mp4')
  // Mediabunny reads the file, but no browser decodes this codec.
  ffmpeg('-i', 'clip.mp4', '-c:v', 'mpeg2video', '-c:a', 'copy', 'mpeg2.mp4')

  // The same with uncompressed sound, without what the codec stores before the start.
  ffmpeg('-i', 'clip.mp4', '-c:v', 'copy', '-c:a', 'pcm_f32le', 'clip exact.mov')
  recordings()
  copySources()

  for (const [name, ...codec] of [
    ['mpeg4.mp4', '-c:v', 'mpeg4'], ['motion.mov', '-c:v', 'mjpeg', '-pix_fmt', 'yuvj420p'], ['motion.mp4', '-c:v', 'mjpeg', '-pix_fmt', 'yuvj420p'],
    ['mpeg2.mov', '-c:v', 'mpeg2video'], ['mpeg2.mkv', '-c:v', 'mpeg2video'], ['mpeg4.mkv', '-c:v', 'mpeg4'], ['prores.mov', '-c:v', 'prores_ks', '-pix_fmt', 'yuv422p10le'],
    ['dnxhd.mov', '-vf', 'scale=1280:720', '-c:v', 'dnxhd', '-profile:v', 'dnxhr_lb', '-pix_fmt', 'yuv422p'], ['old.mov', '-c:v', 'cinepak'],
  ]) ffmpeg('-t', '0.5', '-i', 'clip.mp4', '-an', ...codec, name)
  ffmpeg('-i', 'clip.mp4', '-vn', '-c', 'copy', 'sound only.mp4')
  ffmpeg('-i', 'clip.mp4', '-c:v', 'copy', '-c:a', 'ac3', 'ac3.mp4')
  ffmpeg('-i', 'tone.wav', '-c:a', 'alac', 'lossless.m4a')
  ffmpeg('-i', 'clip.mp4', '-c', 'copy', 'stream.ts')
  ffmpeg('-i', 'tone.wav', '-c:a', 'aac', 'sound.ts')
  writeFileSync(join(fixtures, 'cut short.ts'), readFileSync(join(fixtures, 'stream.ts')).subarray(0, 700))
  writeFileSync(join(fixtures, 'empty.mp4'), '')
  writeFileSync(join(fixtures, 'cut short.mp4'), readFileSync(join(fixtures, 'clip.mp4')).subarray(0, 900))
  writeFileSync(join(fixtures, 'broken.png'), 'not a picture')
  writeFileSync(join(fixtures, 'corrupt.mp4'), Buffer.from('this is not a video '.repeat(400)))
  writeFileSync(join(fixtures, 'notes.xyz'), 'unsupported')
  writeFileSync(join(fixtures, 'folder', 'notes.xyz'), 'unsupported')
  writeFileSync(join(fixtures, 'broken.mattcut'), 'MattCut1 but nothing else')
  writeFileSync(join(fixtures, 'captions.srt'),
    '1\n00:00:00,000 --> 00:00:01,000\nDay one\n\n2\n00:00:01,000 --> 00:00:02,500\n第二天 um at the summit\n')
  writeFileSync(join(fixtures, 'captions.vtt'), 'WEBVTT\n\n00:00.500 --> 00:01.500\nVtt line\n')
  writeFileSync(join(fixtures, 'captions.lrc'), '[00:00.50]First lyric\n[00:01.50]Second lyric\n')
  writeFileSync(join(fixtures, 'captions.txt'), '00:00:00.500 --> 00:00:01.250 Timed text\n')
  writeFileSync(join(fixtures, 'captions.ass'),
    '[Events]\nFormat: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text\n' +
    'Dialogue: 0,0:00:00.50,0:00:01.50,Default,,0,0,0,,{\\b1}Ass line\n')
  if (process.platform === 'win32') speech()
  writeFileSync(join(fixtures, done), '')
}

/** Videos that are large enough for a preview copy. The top shows the number of the frame in eight bits, and below are eight flat colors. */
function copySources() {
  const colors = [[200, 60, 40], [40, 160, 80], [50, 70, 190], [128, 128, 128], [230, 200, 60], [20, 20, 20], [235, 235, 235], [160, 90, 170]]
  const plane = (colors: number[][], i: number) => `'if(lt(Y,3),255*mod(floor(N/pow(2,floor(X/2))),2),${colors.reduceRight((rest, color, x) => `if(lt(X,${2 * x + 2}),${color[i]},${rest})`, '0')})'`
  const picture = (seconds: number, more = '', rate = '30', order = colors) =>
    `nullsrc=s=16x9:r=${rate}:d=${seconds},format=gbrp,geq=r=${plane(order, 0)}:g=${plane(order, 1)}:b=${plane(order, 2)}${more}`
  const large = ',scale=1280:720:flags=neighbor:out_color_matrix=bt709:out_range=tv,format=yuv420p'
  const tags = ['-colorspace', 'bt709', '-color_primaries', 'bt709', '-color_trc', 'bt709', '-color_range', 'tv']
  const h264 = ['-c:v', 'libx264', '-crf', '12', '-c:a', 'aac']
  const sound = (seconds: number) => ['-f', 'lavfi', '-i', `sine=frequency=440:duration=${seconds}:sample_rate=48000`]
  ffmpeg('-f', 'lavfi', '-i', picture(4.2, large), ...sound(4.2), ...h264, ...tags, 'numbers.mp4')
  ffmpeg('-f', 'lavfi', '-i', picture(8.4, large), ...h264, ...tags, 'numbers long.mp4')
  // The colors in the other order tell the pictures of this one from all others.
  ffmpeg('-f', 'lavfi', '-i', picture(8.4, large, '30', colors.toReversed()), ...h264, ...tags, 'numbers other.mp4')
  for (const [name, rate] of [['23.976', '24000/1001'], ['29.97', '30000/1001'], ['60', '60']])
    ffmpeg('-f', 'lavfi', '-i', picture(4.2, large, rate), ...h264, ...tags, `numbers ${name}.mp4`)
  ffmpeg('-f', 'lavfi', '-i', picture(4.2, large + ",settb=1/9000,setpts='(N+0.35*mod(N,3))/30/TB'"), ...h264, ...tags,
    '-fps_mode', 'passthrough', '-enc_time_base', '1:9000', '-video_track_timescale', '9000', 'numbers uneven.mp4')
  // Pictures that end before the sound, without B frames, and the next clip at the same rate. Also two ordinary files.
  const fitted = (size: string) => `,scale=${size}:flags=neighbor:out_color_matrix=bt709:out_range=tv,format=yuv420p`
  const numberedFile = (name: string, rate: number, pictures: number, samples: number, size = '640:360', order = colors) =>
    ffmpeg('-f', 'lavfi', '-i', picture(pictures / rate, fitted(size), String(rate), order), '-f', 'lavfi', '-i', 'sine=frequency=440:sample_rate=48000',
      '-af', `atrim=end_sample=${samples}`, ...h264, '-bf', '0', '-g', '12', ...tags, name)
  for (const [name, [rate, samples]] of Object.entries(shortPictures)) numberedFile(`short ${name}.mp4`, rate, rate * 2, samples)
  for (const rate of [24, 25, 30]) numberedFile(`short next${rate}.mp4`, rate, rate * 2, 96000, '640:360', colors.toReversed())
  numberedFile('numbers 1080.mp4', 30, 150, 241152, '1920:1080')
  numberedFile('numbers full.mp4', 30, 150, 240000)
  ffmpeg('-display_rotation', '-90', '-i', 'numbers.mp4', '-c', 'copy', 'numbers phone.mp4')
  ffmpeg('-itsoffset', '0.5', '-i', 'numbers.mp4', '-i', 'numbers.mp4', '-map', '0:v', '-map', '1:a', '-t', '4.2', '-c', 'copy', 'numbers late.mp4')
  ffmpeg('-f', 'lavfi', '-i', picture(2, large), ...sound(4.2), ...h264, ...tags, 'numbers long sound.mp4')
  ffmpeg('-f', 'lavfi', '-i', picture(4.2, ',scale=960:544:flags=neighbor,format=yuv420p'), ...h264, 'numbers untagged.mp4')
  ffmpeg('-f', 'lavfi', '-i', 'color=red@0.5:s=1280x720:r=30:d=1,format=yuva420p', '-c:v', 'libvpx-vp9', '-deadline', 'realtime', 'clear.webm')
  ffmpeg('-f', 'lavfi', '-i', 'testsrc2=s=3840x2160:r=30:d=3', ...sound(3), '-preset', 'veryfast', '-pix_fmt', 'yuv420p', ...h264.slice(0, 2), '-c:a', 'aac', '4k.mp4')
  // Long enough that its preview copy is not finished while a test opens a dialog.
  ffmpeg('-f', 'lavfi', '-i', 'testsrc2=s=3840x2160:r=30:d=12', ...sound(12), '-preset', 'veryfast', '-pix_fmt', 'yuv420p', ...h264.slice(0, 2), '-c:a', 'aac', '4k long.mp4')
  ffmpeg('-f', 'lavfi', '-i', 'color=lime:s=960x540:r=30:d=30', ...h264, 'wrong.mp4')
  for (const [from, to] of [['scenes.mp4', 'large scenes.mp4'], ['camera one.mp4', 'large one.mp4'], ['camera two.webm', 'large two.mp4']])
    ffmpeg('-i', from, '-vf', 'scale=1280:720', '-c:v', 'libx264', '-preset', 'ultrafast', '-c:a', 'aac', to)
}

/** A white flash and a beep that begin together, at 1 and at 3 seconds. The codecs store something before the start, PCM does not. */
function flashes() {
  const make = (name: string, rate: number, ...codec: string[]) => ffmpeg(
    '-f', 'lavfi', '-i', "color=c=black:s=320x180:r=30:d=4,drawbox=c=white:t=fill:enable='between(t,0.99,1.09)+between(t,2.99,3.09)'",
    '-f', 'lavfi', '-i', `aevalsrc=0.8*sin(2*PI*1000*t)*(between(t\\,1\\,1.1)+between(t\\,3\\,3.1)):d=4:s=${rate}`, '-pix_fmt', 'yuv420p', ...codec, name)
  make('flash 48.mp4', 48000, '-c:v', 'libx264', '-c:a', 'aac', '-b:a', '160k')
  make('flash 44.mp4', 44100, '-c:v', 'libx264', '-c:a', 'aac', '-b:a', '160k')
  make('flash pcm.mov', 48000, '-c:v', 'libx264', '-c:a', 'pcm_s16le')
  make('flash opus.webm', 48000, '-c:v', 'libvpx', '-b:v', '500k', '-c:a', 'libopus')
  // Its sound starts half a second late.
  ffmpeg('-i', 'flash 48.mp4', '-itsoffset', '0.5', '-i', 'flash 48.mp4', '-map', '0:v', '-map', '1:a', '-c', 'copy', 'flash late.mp4')
  // Cut without encoding, so that half a second lies before the start.
  ffmpeg('-ss', '0.5', '-i', 'flash 48.mp4', '-c', 'copy', 'flash cut.mp4')
}

/** Beeps of half a second at 1000 Hz, every two seconds from 0.5 on, long enough to count as speech. */
function spoken() {
  ffmpeg('-f', 'lavfi', '-i', 'color=black:s=320x180:r=30:d=8', '-f', 'lavfi', '-i', 'aevalsrc=0.5*sin(2*PI*1000*t)*between(mod(t\\,2)\\,0.5\\,1):d=8:s=48000',
    '-pix_fmt', 'yuv420p', '-c:v', 'libx264', '-c:a', 'aac', '-b:a', '160k', 'spoken beeps.mp4')
}

/** Recordings of one made-up scene with their own start, volume, noise 10 dB below the sound, rate and codec. */
function recordings() {
  const rate = 48000
  const random = (seed: number) => () => {
    seed = (seed + 0x6d2b79f5) | 0
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed)
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
    return ((t ^ (t >>> 14)) >>> 0) / 2147483648 - 1
  }
  // Bursts of noise with pauses between them, much like speech.
  const scene = (seed: number) => {
    const next = random(seed), out = new Float32Array(45 * rate)
    for (let at = 0; at < out.length;) {
      const length = Math.round((0.08 + 0.2 * Math.abs(next())) * rate), loud = 0.05 + 0.4 * Math.abs(next()), color = 0.05 + 0.3 * Math.abs(next())
      let low = 0
      for (let i = 0; i < length && at + i < out.length; i++) {
        low += color * (next() - low)
        out[at + i] = loud * Math.sin((Math.PI * i) / length) * low
      }
      at += length + Math.round(0.12 * Math.abs(next()) * rate)
    }
    return out
  }
  const record = (sound: Float32Array, name: string, from: number, to: number, volume: number, seed: number, ...codec: string[]) => {
    const part = sound.subarray(Math.round(from * rate), Math.round(to * rate)), next = random(seed)
    const noise = Math.sqrt((3 * part.reduce((sum, one) => sum + one * one, 0)) / part.length / 10)
    const raw = Float32Array.from(part, (one) => volume * 2 * (one + noise * next()))
    writeFileSync(join(fixtures, 'take.raw'), Buffer.from(raw.buffer))
    const picture = name.endsWith('.wav') ? [] : ['-f', 'lavfi', '-i', `testsrc2=s=320x180:r=30:d=${to - from}`, '-pix_fmt', 'yuv420p']
    ffmpeg('-f', 'f32le', '-ar', String(rate), '-ac', '1', '-i', 'take.raw', ...picture, ...codec, name)
  }
  const all = scene(1)
  record(all, 'camera one.mp4', 5, 35, 1, 2, '-c:v', 'libx264', '-c:a', 'aac', '-b:a', '128k', '-ar', '44100')
  record(all, 'camera two.webm', 12.345, 40, 0.2, 3, '-c:v', 'libvpx-vp9', '-deadline', 'realtime', '-cpu-used', '8', '-c:a', 'libopus', '-b:a', '96k')
  record(all, 'recorder.wav', 1.789, 30, 0.6, 4, '-ar', '22050')
  record(scene(99), 'unrelated.wav', 0, 25, 0.8, 5, '-ar', '44100')
  rmSync(join(fixtures, 'take.raw'))
}

// Offline Windows voices, as in web/test/speech-fixtures.ps1. Caption tests skip without them.
function speech() {
  const say = (voice: string, file: string, line: string) =>
    `$s=[System.Speech.Synthesis.SpeechSynthesizer]::new();$s.SelectVoice('${voice}');$s.Rate=-1;` +
    `$s.SetOutputToWaveFile('${join(fixtures, file)}');$s.Speak('${line}');$s.Dispose();`
  execFileSync('powershell', ['-NoProfile', '-Command', 'Add-Type -AssemblyName System.Speech;' +
    say('Microsoft Zira Desktop', 'zira.wav', 'The train leaves at nine in the morning.') +
    say('Microsoft David Desktop', 'david.wav', 'Welcome to the garden.')])
  ffmpeg('-i', 'zira.wav', '-i', 'david.wav', '-filter_complex',
    '[0:a]apad=whole_dur=4[a];[1:a]adelay=500:all=1,apad=whole_dur=4[b];[a][b]join=inputs=2:channel_layout=stereo[o]',
    '-map', '[o]', 'stereo.wav')
  // The same two voices one after the other on a single track.
  ffmpeg('-i', 'zira.wav', '-i', 'david.wav', '-filter_complex',
    '[0:a]apad=pad_dur=0.8[a];[a][1:a]concat=n=2:v=0:a=1[o]', '-map', '[o]', 'dialogue.wav')
}
