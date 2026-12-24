// Measures a long 4K export in Chromium and in the desktop app. Windows only, and not part of the test suite.
// Needs ffmpeg, a finished `npm run build`, and the packages of ../e2e and ../desktop.
//   node scripts/measure-export.mjs [browser|desktop|both] [minutes]
import { execFileSync, spawn, spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync, statSync } from 'node:fs'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { preview } from 'vite'

const root = fileURLToPath(new URL('../..', import.meta.url))
const { chromium, _electron } = createRequire(join(root, 'e2e/package.json'))('@playwright/test')
const [which = 'both', minutes = '10'] = process.argv.slice(2)
const seconds = Number(minutes) * 60
const files = join(root, 'e2e/.fixtures/measure')
const source = join(files, `4k-${seconds}s.mp4`)
const overlay = join(files, 'overlay.png')
const ffmpeg = (...args) => execFileSync('ffmpeg', ['-v', 'error', '-y', ...args], { cwd: files, stdio: 'inherit' })

function makeSource() {
  mkdirSync(files, { recursive: true })
  if (!existsSync(overlay)) ffmpeg('-f', 'lavfi', '-i', 'testsrc=s=640x360', '-frames:v', '1', overlay)
  if (existsSync(source)) return
  // Ten seconds of moving, grainy picture, repeated without encoding it again. The sound runs through.
  ffmpeg('-f', 'lavfi', '-i', 'testsrc2=s=3840x2160:r=30:d=10', '-vf', 'noise=alls=12:allf=t', '-c:v', 'libx264',
    '-preset', 'veryfast', '-b:v', '45M', '-maxrate', '60M', '-bufsize', '90M', '-pix_fmt', 'yuv420p', '-g', '30', 'part.mp4')
  ffmpeg('-stream_loop', '-1', '-i', 'part.mp4', '-f', 'lavfi', '-i', 'sine=frequency=440:sample_rate=48000',
    '-map', '0:v', '-map', '1:a', '-c:v', 'copy', '-c:a', 'aac', '-t', String(seconds), '-movflags', '+faststart', source)
}

/** Samples the memory of the app's processes each second. A worker runs inside its page's process. */
function watchMemory(profile) {
  const script = `
    $ErrorActionPreference = 'SilentlyContinue'
    while ($true) {
      $all = Get-CimInstance Win32_Process -Filter "Name='chrome.exe' OR Name='electron.exe'"
      $ids = @($all | Where-Object { $_.CommandLine -like '*${profile.replaceAll("'", "''")}*' } | ForEach-Object { $_.ProcessId })
      foreach ($p in $all) {
        if ($ids -notcontains $p.ProcessId -and $ids -notcontains $p.ParentProcessId) { continue }
        $type = if ($p.CommandLine -match '--type=([a-z-]+)') { $matches[1] } else { 'main' }
        [Console]::Out.WriteLine("$type $($p.ProcessId) $($p.WorkingSetSize) $([int64]$p.PrivatePageCount)")
      }
      Start-Sleep -Milliseconds 1000
    }`
  const child = spawn('powershell', ['-NoProfile', '-Command', script])
  const peaks = {}
  let rest = ''
  child.stdout.on('data', (data) => {
    const lines = (rest + data).split(/\r?\n/)
    rest = lines.pop()
    for (const line of lines) {
      const [type, id, working, own] = line.split(' ')
      const peak = (peaks[type + ' ' + id] ??= { workingSetMB: 0, privateMB: 0 })
      peak.workingSetMB = Math.max(peak.workingSetMB, Math.round(working / 2 ** 20))
      peak.privateMB = Math.max(peak.privateMB, Math.round(own / 2 ** 20))
    }
  })
  return { peaks, reset: () => Object.keys(peaks).forEach((key) => delete peaks[key]), stop: () => child.kill() }
}

async function prepare(page) {
  const field = async (name, value) => {
    await page.getByLabel(name, { exact: true }).fill(String(value))
    await page.getByLabel(name, { exact: true }).press('Enter')
  }
  await page.locator('.filmstrip').first().waitFor()
  await page.locator('.wait').waitFor({ state: 'detached' })
  await page.getByRole('button', { name: 'Projects', exact: true }).click()
  await page.getByRole('button', { name: 'New project', exact: true }).click()
  await page.locator('.filmstrip').waitFor({ state: 'detached' })
  await page.getByLabel('Import footage and music').setInputFiles([source])
  await page.locator('.filmstrip').waitFor({ timeout: 300_000 })
  await page.locator('.wait').waitFor({ state: 'detached', timeout: 300_000 })
  await page.getByLabel('Import footage and music').setInputFiles([overlay])
  await page.getByRole('button', { name: 'Add overlay · overlay.png' }).click()
  // The import also puts the picture at the end of the timeline. Only the overlay stays.
  const still = page.locator('.filmstrip').nth(1)
  if (await still.count()) {
    await still.click()
    await page.getByRole('button', { name: 'Remove shot', exact: true }).click()
  }
  await page.locator('.lane.overlays button').click()
  await field('Length (s)', seconds)
  await page.locator('.edit-tabs').getByRole('button', { name: 'Text' }).click()
  await page.getByRole('button', { name: 'Title', exact: true }).click()
  await field('Start (s)', 0)
  await field('End (s)', seconds)
  await page.locator('.saved').getByText('Saved locally').waitFor({ timeout: 300_000 })
}

async function measure(app) {
  const profile = realpathSync(mkdtempSync(join(tmpdir(), 'mattcut-measure-')))
  let server, context, page, memory
  try {
    if (app === 'browser') {
      server = await preview({ root: join(root, 'web'), preview: { host: '127.0.0.1', port: 4600 }, logLevel: 'error' })
      context = await chromium.launchPersistentContext(profile, {
        channel: 'chromium', args: ['--mute-audio'], viewport: { width: 1440, height: 900 }, serviceWorkers: 'block',
      })
      page = await context.newPage()
      await page.goto(server.resolvedUrls.local[0])
    } else {
      const env = { ...process.env }
      delete env.ELECTRON_RUN_AS_NODE
      context = await _electron.launch({
        executablePath: createRequire(join(root, 'desktop/package.json'))('electron'),
        args: ['-r', join(root, 'e2e/electron-mocks.cjs'), join(root, 'desktop'), '--user-data-dir=' + profile, '--mute-audio'],
        env,
      })
      page = await context.firstWindow()
    }
    await prepare(page)
    memory = watchMemory(profile)
    await page.waitForTimeout(5000)
    const before = structuredClone(memory.peaks)
    memory.reset()
    await page.getByRole('button', { name: 'Export', exact: true }).click()
    await page.getByLabel('Resolution').selectOption('2160')
    await page.getByLabel('Format').selectOption('mp4')
    const started = performance.now()
    await page.getByRole('button', { name: 'Export video', exact: true }).click()
    const link = page.locator('.export-actions a[download]')
    const alert = page.locator('.export-message[role=alert]')
    const stopped = () => alert.count().then(async (n) => n && Promise.reject(new Error(await alert.innerText())))
    while (!(await link.count())) {
      await stopped()
      await page.waitForTimeout(250)
    }
    const time = (performance.now() - started) / 1000
    const during = structuredClone(memory.peaks)
    // Private storage is a plain folder in the profile, but its names are hidden. Save the file as a person would.
    const saved = join(profile, 'export.mp4')
    if (app === 'browser') {
      const [download] = await Promise.all([page.waitForEvent('download'), link.click()])
      await download.saveAs(saved)
    } else {
      await context.evaluate(({ session }, path) => {
        session.defaultSession.once('will-download', (_event, item) => {
          item.setSavePath(path)
          item.once('done', (_done, state) => { globalThis.saved = state })
        })
      }, saved)
      await link.click()
      while (!(await context.evaluate(() => globalThis.saved))) await page.waitForTimeout(250)
    }
    const probe = JSON.parse(execFileSync('ffprobe', ['-v', 'error', '-count_packets', '-show_entries',
      'stream=codec_name,profile,width,height,avg_frame_rate,nb_read_packets,bit_rate,duration:format=duration,bit_rate', '-of', 'json', saved]).toString())
    // Decodes the last ten seconds, so that a damaged end is noticed.
    const tail = spawnSync('ffmpeg', ['-v', 'error', '-sseof', '-10', '-i', saved, '-f', 'null', '-']).stderr.toString()
    return { app, sourceSeconds: seconds, exportSeconds: +time.toFixed(1), framesPerSecond: +((seconds * 30) / time).toFixed(1),
      fileMB: Math.round(statSync(saved).size / 1e6), memoryBefore: before, memoryDuring: during, probe, tailErrors: tail }
  } finally {
    memory?.stop()
    await context?.close()
    await server?.close()
    rmSync(profile, { recursive: true, force: true, maxRetries: 20, retryDelay: 500 })
  }
}

makeSource()
for (const app of which === 'both' ? ['browser', 'desktop'] : [which])
  console.log(JSON.stringify(await measure(app), null, 2))
process.exit()
