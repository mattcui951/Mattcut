const semver = require('semver')

const repository = 'mattcui951/Mattcut'
const releaseAPI = `https://api.github.com/repos/${repository}/releases/latest`
const releaseTags = `https://github.com/${repository}/releases/tag/`
const updateInterval = 30 * 60 * 1000

function newerRelease(current, release) {
  const tag = release?.tag_name
  const version = typeof tag === 'string' && tag === tag.trim() && semver.valid(tag)
  if (!version || semver.prerelease(version) || release.draft || release.prerelease) return null
  if (!semver.valid(current) || !semver.gt(version, current)) return null
  return { version, url: releaseTags + encodeURIComponent(tag) }
}

function retryTime(headers, now = Date.now()) {
  const delay = headers.get('retry-after')
  const reset = Number(headers.get('x-ratelimit-reset')) * 1000
  if (delay && /^\d+$/.test(delay)) return now + Number(delay) * 1000
  return Math.max(now + updateInterval, Date.parse(delay || '') || 0, reset)
}

function createUpdateChecker({ version, getWindow, showMessageBox, openExternal, fetchRelease = globalThis.fetch }) {
  let inFlight
  let announcedVersion
  let blockedUntil = 0

  function check(manual = false) {
    if (inFlight) {
      inFlight.manual ||= manual
      return inFlight.pending
    }
    const job = { manual }
    job.pending = run(job).finally(() => { inFlight = null })
    inFlight = job
    return job.pending
  }

  async function run(job) {
    let update, unreachable = false
    try {
      if (Date.now() < blockedUntil) throw Error('Rate limited')
      const response = await fetchRelease(releaseAPI, {
        headers: { Accept: 'application/vnd.github+json', 'User-Agent': `MattCut/${version}` },
        redirect: 'error',
        signal: AbortSignal.timeout(8000),
      })
      if (response.ok) {
        update = newerRelease(version, await response.json())
      } else if (response.status !== 404) {
        if (response.status === 403 || response.status === 429) blockedUntil = retryTime(response.headers)
        throw Error(`Unexpected release response: ${response.status}`)
      }
    } catch {
      unreachable = true
    }

    const window = getWindow()
    if (!window) return
    if (update && (job.manual || announcedVersion !== update.version)) {
      announcedVersion = update.version
      const { response } = await showMessageBox(window, {
        type: 'info',
        title: 'MattCut update available',
        message: `MattCut ${update.version} is available.`,
        detail: 'Open GitHub to see the release notes and download the installer.',
        buttons: ['Open release', 'Later'],
        defaultId: 1,
        cancelId: 1,
      })
      if (response === 0) await openExternal(update.url)
    } else if (job.manual) {
      await showMessageBox(window, {
        type: 'info',
        title: 'MattCut updates',
        message: unreachable ? 'Could not check for updates. Try again later.' : 'You have the latest version of MattCut.',
      })
    }
  }

  return { check }
}

module.exports = { createUpdateChecker, newerRelease, updateInterval }
