import { memo, useEffect, useState } from 'react'
import { decodeAudioFile, decodeCameraAudio, type AudioItem } from './audio'

export const Waveform = memo(function Waveform({ item }: { item: AudioItem }) {
  const [path, setPath] = useState('')
  const { file, offset, speed = 1, loopDuration } = item
  const length = item.end - item.start
  const count = Math.min(2200, Math.max(140, Math.ceil(length * 90)))
  useEffect(() => {
    let live = true
    async function sample() {
      const buffer = loopDuration ? await decodeCameraAudio(file, loopDuration) : await decodeAudioFile(file)
      if (!buffer || !live) return
      const data = buffer.getChannelData(0)
      const step = (length * speed * buffer.sampleRate) / count
      const columns = []
      for (let i = 0; i < count; i++) {
        const start = offset * buffer.sampleRate + i * step
        let amplitude = 0
        for (let j = 0; j < step; j += Math.max(1, step / 40)) {
          const pos = Math.floor(start + j)
          amplitude = Math.max(amplitude, Math.abs(data[loopDuration ? pos % data.length : pos] || 0))
        }
        const h = Math.min(9, Math.max(0.5, amplitude * 12))
        columns.push('M' + i + ' ' + (10 - h).toFixed(1) + 'v' + (h * 2).toFixed(1))
      }
      setPath(columns.join(''))
    }
    void sample().catch(() => setPath(''))
    return () => {
      live = false
    }
  }, [file, offset, speed, loopDuration, length, count])
  return (
    <svg aria-hidden="true" viewBox={'0 0 ' + count + ' 20'} preserveAspectRatio="none">
      <path d={path} fill="none" stroke="currentColor" />
    </svg>
  )
})
