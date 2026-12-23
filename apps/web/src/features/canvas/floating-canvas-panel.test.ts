import { readFileSync } from 'node:fs'
import type { ReactElement } from 'react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { FloatingCanvasPanel } from './floating-canvas-panel'

import {
  clampPanelPosition, getPanelDragPosition, readPanelPosition, savePanelPosition, togglePanelPin,
} from './floating-canvas-panel-position'

const hooks = vi.hoisted(() => ({ slot: 0, values: [] as unknown[] }))
vi.mock('react', async importOriginal => ({
  ...await importOriginal<typeof import('react')>(),
  useLayoutEffect: () => {},
  useRef: (value: unknown) => {
    const slot = hooks.slot++
    return hooks.values[slot] ??= { current: value }
  },
  useState: (value: () => unknown) => {
    const slot = hooks.slot++
    hooks.values[slot] ??= typeof value === 'function' ? value() : value
    return [hooks.values[slot], (next: unknown) => { hooks.values[slot] = next }]
  },
}))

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

describe('integrated panel controls', () => {
  it.each(['toolbar', 'style-panel', 'top-capsule'] as const)(
    'captures the %s grip, clamps the drag, saves it, and returns to dock on pin or double-click', name => {
      hooks.values = []
      const storage = new Map<string, string>()
      vi.stubGlobal('localStorage', { getItem: storage.get.bind(storage), setItem: storage.set.bind(storage) })
      const shield = vi.fn()
      const render = () => {
        hooks.slot = 0
        return FloatingCanvasPanel({ name, onCanvasPointer: shield, children: 'native content' })
      }
      const docked = render()
      const element = {
        getBoundingClientRect: () => ({ left: 40, top: 60, width: 100, height: 40 }),
        offsetParent: { getBoundingClientRect: () => ({ left: 20, top: 10, width: 360, height: 240 }) },
      }
      docked.props.ref.current = element
      type GripHandlers = Record<'onPointerDown' | 'onPointerMove' | 'onPointerUp' | 'onDoubleClick', (event: unknown) => void>
      type Controls = ReactElement<{ children: [ReactElement<GripHandlers>, ReactElement<{ onClick: () => void }>] }>
      const [controls, content] = docked.props.children as [Controls, string]
      expect(content).toBe('native content')
      expect(controls.props.children).toHaveLength(2)
      const [grip, pin] = controls.props.children
      const target = { setPointerCapture: vi.fn(), hasPointerCapture: () => true, releasePointerCapture: vi.fn() }
      const pointer = {
        button: 0, pointerId: 3, clientX: 50, clientY: 70, currentTarget: target,
        stopPropagation: vi.fn(),
      }
      const dragToEdge = () => {
        grip.props.onPointerDown(pointer)
        grip.props.onPointerMove({ ...pointer, clientX: -500, clientY: 2000 })
        expect(render().props).toMatchObject({ 'data-dragging': true, 'data-pinned': false, style: { left: 8, top: 192 } })
        expect(readPanelPosition(name).pinned).toBe(true)
        grip.props.onPointerUp(pointer)
        expect(readPanelPosition(name)).toEqual({ x: 8, y: 192, pinned: false })
      }
      dragToEdge()
      expect(pointer.stopPropagation).toHaveBeenCalledTimes(3)
      expect(shield).toHaveBeenCalledTimes(3)
      expect(target.setPointerCapture).toHaveBeenCalledWith(3)
      expect(target.releasePointerCapture).toHaveBeenCalledWith(3)
      pin.props.onClick()
      expect(render().props['data-pinned']).toBe(true)
      dragToEdge()
      grip.props.onDoubleClick(pointer)
      expect(render().props).toMatchObject({ 'data-pinned': true, style: undefined })
      expect(readPanelPosition(name).pinned).toBe(true)
    },
  )

  it('docks against the canvas edges with a single surface for each panel', () => {
    const css = readFileSync(new URL('./floating-canvas-panel.css', import.meta.url), 'utf8')
    expect(css).toMatch(/\[data-panel=toolbar\]\[data-pinned=true\]\s*\{\s*bottom: 12px/)
    expect(css).toMatch(/\[data-panel=style-panel\]\[data-pinned=true\]\s*\{\s*top: 68px; right: 12px/)
    expect(css).toMatch(/\[data-panel=top-capsule\]\[data-pinned=true\]\s*\{\s*top: 12px/)
    expect(css).toMatch(/\[data-pinned=true\]\s*\{\s*inset-inline: 0;\s*margin-inline: auto/)
    expect(css).toMatch(/\.floating-panel-controls\s*\{[^}]*\}/)
    expect(css.match(/\.floating-panel-controls\s*\{[^}]*\}/)?.[0]).not.toMatch(/border|background|shadow/)
  })
})
