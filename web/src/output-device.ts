import { useEffect, useRef, useState } from 'react'

export type Device = { id: string; name: string }
export const canChooseOutput = typeof AudioContext !== 'undefined' && 'setSinkId' in AudioContext.prototype
const storage = 'mattcut-output-device'

/** The stored device. Anything damaged counts as the system default. */
export function readDevice(saved: string | null): Device | undefined {
  try {
    const { id, name } = JSON.parse(saved ?? '{}') ?? {}
    if (typeof id === 'string' && id && typeof name === 'string') return { id, name }
  } catch {
    // Damaged.
  }
}

/** The chosen output device and the connected ones. `sink` is the one to play on, with '' for the system default. */
export function useOutputDevice(report: (message: string) => void) {
  const [chosen, choose] = useState(() => {
    try {
      return readDevice(localStorage.getItem(storage))
    } catch {
      // Storage can be blocked. The choice then lasts until the page closes.
    }
  })
  const [devices, setDevices] = useState<Device[]>()
  const [failed, fail] = useState('')
  const reported = useRef(false)
  // Without a permission browsers list outputs without names, or not at all.
  const hidden = !!devices && !devices.length
  const missing = !!chosen && (failed === chosen.id || (!!devices?.length && !devices.some(({ id }) => id === chosen.id)))

  const refresh = async () => {
    const found = (await navigator.mediaDevices?.enumerateDevices?.().catch(() => [])) ?? []
    // The system default has its own entry.
    setDevices(found.flatMap(({ kind, deviceId, label }) => (kind === 'audiooutput' && label && deviceId !== 'default' ? { id: deviceId, name: label } : [])))
    fail('')
  }
  useEffect(() => {
    if (!canChooseOutput) return
    void refresh()
    navigator.mediaDevices?.addEventListener('devicechange', refresh)
    return () => navigator.mediaDevices?.removeEventListener('devicechange', refresh)
  }, [])
  useEffect(() => {
    if (!missing || reported.current) return
    reported.current = true
    report(`"${chosen.name}" is not connected. Sound plays on the system default.`)
  }, [missing])

  return {
    chosen, devices: devices ?? [], hidden,
    sink: canChooseOutput && chosen && !missing ? chosen.id : '',
    /** The browser refused the device after all. */
    fail,
    choose(next?: Device) {
      choose(next)
      try {
        if (next) localStorage.setItem(storage, JSON.stringify(next))
        else localStorage.removeItem(storage)
      } catch {
        // As above.
      }
    },
    async showNames() {
      try {
        const stream = await navigator.mediaDevices.getUserMedia({ audio: true })
        for (const track of stream.getTracks()) track.stop()
      } catch {
        // Refused. The button stays.
      }
      await refresh()
    },
  }
}
export type OutputDevice = ReturnType<typeof useOutputDevice>
