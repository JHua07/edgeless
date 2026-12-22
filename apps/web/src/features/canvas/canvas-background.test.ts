import { expect, it } from 'vitest'
import { backgroundPatternTransform, backgroundScreenStep } from './canvas-background'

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

it('keeps the SVG spacing and translations finite for extreme camera values', () => {
  for (const z of [1e308, Number.MIN_VALUE, 0, -0, -1, NaN, Infinity, 0.02, 1, 32]) {
    const step = backgroundScreenStep('grid', z)
    expect(Number.isFinite(step)).toBe(true)
    for (const x of [1e308, -1e308, -0, NaN, Infinity]) {
      const transform = backgroundPatternTransform({ x, y: -x, z }, step * 5, step / 2)
      expect(transform).toMatch(/^translate\(.+ .+\)$/)
      expect(transform).not.toMatch(/NaN|Infinity/)
    }
  }
  expect(backgroundPatternTransform({ x: 1e308, y: NaN, z: 32 }, 24, 12)).toBe('translate(0 0)')
  expect(backgroundPatternTransform({ x: 31, y: -0, z: 1 }, 24, 12)).toBe('translate(-5 -12)')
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
