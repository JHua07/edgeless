import { expect, it } from 'vitest'
import { hasMeaningfulViewportChange, normalizeViewport } from './canvas-viewport'

const origin = { x: 0, y: 0, z: 1, pageId: 'page:one' }

it('ignores changes within the pan and zoom tolerances', () => {
  expect(hasMeaningfulViewportChange(origin, { ...origin, x: 1, y: -1, z: 1.0049 })).toBe(false)
})

it.each([{ x: 1.01 }, { y: -1.01 }, { z: 0.9949 }, { pageId: 'page:two' }])(
  'detects a meaningful change in %j', change => {
    expect(hasMeaningfulViewportChange(origin, { ...origin, ...change })).toBe(true)
  },
)

it('rounds translations and clamps zoom while keeping the page id', () => {
  expect(normalizeViewport({ ...origin, x: -2.6, y: 12.6, z: 0.001 }))
    .toEqual({ ...origin, x: -3, y: 13, z: 0.02 })
  expect(normalizeViewport({ ...origin, z: 40 }).z).toBe(32)
  expect(normalizeViewport({ ...origin, z: 1.125 }).z).toBe(1.125)
  expect(hasMeaningfulViewportChange({ ...origin, z: 0.02 }, { ...origin, z: 0.001 })).toBe(false)
})
