import { expect, it } from 'vitest'
import { backgroundScreenStep } from './canvas-background'

it.each([
  { zoom: 0.05, scale: 16 },
  { zoom: 0.25, scale: 4 },
  { zoom: 1, scale: 1 },
  { zoom: 4, scale: 0.25 },
  { zoom: 0.02, scale: 64 },
  { zoom: 32, scale: 0.03125 },
])('adapts the dot, grid and line spacing at zoom $zoom', ({ zoom, scale }) => {
  expect(backgroundScreenStep('dots', zoom)).toBeCloseTo(24 * scale * zoom)
  expect(backgroundScreenStep('grid', zoom)).toBeCloseTo(24 * scale * zoom)
  expect(backgroundScreenStep('lines', zoom)).toBeCloseTo(32 * scale * zoom)
})

it('keeps dots, grid cells and rules between 14 and 48 screen pixels as zoom changes', () => {
  for (let exponent = -6; exponent <= 6; exponent += 0.125) {
    for (const mode of ['dots', 'grid', 'lines'] as const) {
      const step = backgroundScreenStep(mode, 2 ** exponent)
      expect(step).toBeGreaterThanOrEqual(14)
      expect(step).toBeLessThanOrEqual(48)
    }
  }
})
