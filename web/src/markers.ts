export const markerPalette = [
  { name: 'Blue', color: '#86d2ff' },
  { name: 'Mint', color: '#93dfc4' },
  { name: 'Yellow', color: '#f4ca6c' },
  { name: 'Coral', color: '#ff916d' },
  { name: 'Pink', color: '#f4a9d2' },
  { name: 'Lavender', color: '#c7b6ff' },
] as const

export const defaultMarkerColor = markerPalette[0].color

export function adjacentMarker(markers: number[], time: number, dir: 1 | -1): number | undefined {
  let result: number | undefined
  for (const marker of markers) {
    const distance = (marker - time) * dir
    if (distance > 0.000001 && (result === undefined || distance < (result - time) * dir)) {
      result = marker
    }
  }
  return result
}

export function markerNear(markers: number[], time: number, fps: number): number | undefined {
  let result: number | undefined
  let distance = 1 / fps
  for (const marker of markers) {
    const delta = Math.abs(marker - time)
    if (delta < distance) {
      result = marker
      distance = delta
    }
  }
  return result
}
