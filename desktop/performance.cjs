const fs = require('node:fs')
const path = require('node:path')

const both = { graphicsCard: true, videoDecoding: true }
const fileIn = (folder) => path.join(folder, 'performance.json')

/** What the user chose. A missing or damaged file turns both on. */
function readPerformance(folder) {
  try {
    const saved = JSON.parse(fs.readFileSync(fileIn(folder), 'utf8'))
    return { graphicsCard: saved?.graphicsCard !== false, videoDecoding: saved?.videoDecoding !== false }
  } catch {
    return { ...both }
  }
}

function writePerformance(folder, choice) {
  // In two steps, so that a crash leaves the old file or the new one.
  const file = fileIn(folder), next = file + '.new'
  fs.writeFileSync(next, JSON.stringify(choice))
  fs.renameSync(next, file)
}

/** Works only before the app is ready. */
function applyPerformance(app, { graphicsCard, videoDecoding }) {
  if (!graphicsCard) app.disableHardwareAcceleration()
  if (!graphicsCard || !videoDecoding) app.commandLine.appendSwitch('disable-accelerated-video-decode')
}

/** The Performance menu. `isSaved` says whether the open project is saved as it is. Each change asks when to restart. */
function performanceMenu({ folder, getWindow, isSaved, showMessageBox, showErrorBox, restart }) {
  let choice = readPerformance(folder)
  const entry = (key, label) => ({
    id: key,
    label,
    type: 'checkbox',
    checked: choice[key],
    enabled: key !== 'videoDecoding' || choice.graphicsCard,
    async click(item) {
      const next = { ...choice, [key]: !choice[key] }
      const saved = await isSaved()
      const { response } = await showMessageBox(getWindow(), {
        type: 'question',
        title: 'Performance',
        message: 'MattCut has to restart for this.',
        detail: 'A running export or recording stops.' + (saved ? ' Your project is saved.' : ''),
        buttons: ['Restart now', 'Later', 'Cancel'],
        defaultId: 0,
        cancelId: 2,
        noLink: true,
      })
      try {
        if (response !== 2) {
          writePerformance(folder, next)
          choice = next
        }
      } catch (error) {
        showErrorBox('MattCut could not save this choice', error.message)
        return
      } finally {
        item.checked = choice[key]
        item.menu.getMenuItemById('videoDecoding').enabled = choice.graphicsCard
      }
      if (response === 0) restart()
    },
  })
  return {
    label: 'Performance',
    submenu: [entry('graphicsCard', 'Use Graphics Card'), entry('videoDecoding', 'Decode Video on Graphics Card')],
  }
}

module.exports = { applyPerformance, performanceMenu, readPerformance }
