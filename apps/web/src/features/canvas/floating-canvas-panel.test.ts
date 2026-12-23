import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  clampPanelPosition, getPanelDragPosition, readPanelPosition, savePanelPosition, togglePanelPin,
} from './floating-canvas-panel-position'

afterEach(() => vi.unstubAllGlobals())

describe('floating canvas panel positioning', () => {
  it('keeps each edge eight pixels inside the canvas', () => {
    const panel = { width: 200, height: 150 }
    const bounds = { width: 600, height: 400 }
    expect(clampPanelPosition({ x: -12, y: 950 }, panel, bounds)).toEqual({ x: 8, y: 242 })
    expect(clampPanelPosition({ x: 999, y: 0 }, panel, bounds)).toEqual({ x: 392, y: 8 })
    expect(clampPanelPosition({ x: 35, y: 80 }, panel, bounds)).toEqual({ x: 35, y: 80 })
    expect(clampPanelPosition({ x: 392, y: 242 }, panel, { width: 510, height: 210 })).toEqual({ x: 302, y: 52 })
  })

  it('unlocks at the measured dock and restores the default dock when repinned', () => {
    const pinned = { pinned: true, x: 0, y: 0 }
    const dock = { x: 200, y: 350 }
    const floating = togglePanelPin(pinned, dock)
    expect(floating).toEqual({ pinned: false, ...dock })
    expect(togglePanelPin({ ...floating, y: 100 }, dock)).toEqual(pinned)
  })

  it('applies the pointer delta after the three-pixel threshold and keeps tracking the original grip offset', () => {
    const origin = { x: 20, y: 40 }
    const start = { x: 400, y: 300 }
    expect(getPanelDragPosition(origin, start, { x: 403, y: 300 }, false)).toBeNull()
    expect(getPanelDragPosition(origin, start, { x: 403, y: 298 }, false)).toEqual({ pinned: false, x: 23, y: 38 })
    expect(getPanelDragPosition(origin, start, { x: 375, y: 312 }, true)).toEqual({ pinned: false, x: -5, y: 52 })
    expect(getPanelDragPosition(origin, start, start, true)).toEqual({ pinned: false, ...origin })
  })
})

describe('floating canvas panel persistence', () => {
  const fallback = { pinned: true, x: 0, y: 0 }

  it('keeps independent localStorage keys and round-trips each position', () => {
    const storage = new Map<string, string>()
    vi.stubGlobal('localStorage', { getItem: (key: string) => storage.get(key), setItem: storage.set.bind(storage) })
    expect(readPanelPosition('toolbar')).toEqual(fallback)
    const toolbar = { pinned: false, x: 21.5, y: 89 }
    const style = { pinned: false, x: 302, y: 80 }
    savePanelPosition('toolbar', toolbar)
    savePanelPosition('style-panel', style)
    expect(storage.get('edgeless:canvas-panel:toolbar')).toBe(JSON.stringify(toolbar))
    expect(storage.get('edgeless:canvas-panel:style-panel')).toBe(JSON.stringify(style))
    expect(readPanelPosition('toolbar')).toEqual(toolbar)
    expect(readPanelPosition('style-panel')).toEqual(style)
  })

  it.each(['{', 'null', '{}', '{"pinned":false,"x":"10","y":42}', '{"pinned":true,"x":1e999,"y":0}'])(
    'falls back to the default dock with invalid storage %s', stored => {
      vi.stubGlobal('localStorage', { getItem: () => stored })
      expect(readPanelPosition('toolbar')).toEqual(fallback)
    },
  )

  it('tolerates unavailable storage in Node or a browser that blocks access', () => {
    vi.stubGlobal('localStorage', undefined)
    expect(readPanelPosition('toolbar')).toEqual(fallback)
    expect(() => savePanelPosition('toolbar', fallback)).not.toThrow()
    const fail = () => { throw new Error('Storage blocked') }
    vi.stubGlobal('localStorage', { getItem: fail, setItem: fail })
    expect(readPanelPosition('toolbar')).toEqual(fallback)
    expect(() => savePanelPosition('toolbar', fallback)).not.toThrow()
  })
})
