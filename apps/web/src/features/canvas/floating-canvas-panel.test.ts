import { readFileSync } from 'node:fs'
import type { ReactElement } from 'react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { FloatingCanvasPanel } from './floating-canvas-panel'

import {
  clampPanelPosition, getPanelDragPosition, readPanelCollapsed, readPanelPosition,
  savePanelCollapsed, savePanelPosition, togglePanelPin,
} from './floating-canvas-panel-position'
import { rectsOverlap, resolveOverlayPlacement, resolvePanelCollision } from './floating-panel-collision'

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
  it('clears both feedback attributes when two panels reverse collision roles', () => {
    vi.useFakeTimers()
    vi.stubGlobal('window', { setTimeout, clearTimeout })
    const bounds = { left: 0, top: 0, width: 500, height: 350 }
    const elements: HTMLElement[] = []
    const pane = {
      querySelectorAll: () => elements,
      dispatchEvent: vi.fn(),
    }
    type Grip = ReactElement<Record<'onPointerDown' | 'onPointerMove' | 'onPointerUp', (event: unknown) => void>>
    function panel(name: 'toolbar' | 'top-capsule', left: number) {
      hooks.values = []
      hooks.slot = 0
      const view = FloatingCanvasPanel({ name, children: null })
      const node = {
        dataset: { panel: name, colliding: undefined, bumped: undefined },
        style: { setProperty: vi.fn() },
        closest: () => pane,
        contains: () => false,
        offsetParent: { getBoundingClientRect: () => bounds },
        getBoundingClientRect: () => ({ left, top: 60, width: 100, height: 40 }),
      }
      view.props.ref.current = node
      elements.push(node as unknown as HTMLElement)
      const [controls] = view.props.children as [ReactElement<{ children: Grip[] }>]
      const grip = controls.props.children[0]!
      return {
        node,
        collide(targetX: number) {
          const currentTarget = { setPointerCapture: vi.fn(), hasPointerCapture: () => false }
          const pointer = { button: 0, pointerId: 1, clientX: left, clientY: 60, currentTarget, stopPropagation: vi.fn() }
          grip.props.onPointerDown(pointer)
          grip.props.onPointerMove({ ...pointer, clientX: targetX })
          grip.props.onPointerUp(pointer)
        },
      }
    }
    try {
      const toolbar = panel('toolbar', 40)
      const capsule = panel('top-capsule', 220)
      toolbar.collide(220)
      vi.advanceTimersByTime(100)
      capsule.collide(40)
      for (const { node } of [toolbar, capsule]) {
        expect(node.dataset).toMatchObject({ bumped: 'true', colliding: 'true' })
      }
      vi.advanceTimersByTime(341)
      for (const { node } of [toolbar, capsule]) {
        expect(node.dataset).not.toHaveProperty('bumped')
        expect(node.dataset).not.toHaveProperty('colliding')
      }
    } finally {
      vi.useRealTimers()
    }
  })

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

  it('docks top-capsule at top-left, toolbar at bottom-center, and defines collision bumper styles', () => {
    const css = readFileSync(new URL('./floating-canvas-panel.css', import.meta.url), 'utf8')
    expect(css).toMatch(/\[data-panel=top-capsule\]\[data-pinned=true\]\s*\{\s*top: 12px;\s*left: 12px/)
    expect(css).toMatch(/\[data-panel=toolbar\]\[data-pinned=true\]\s*\{\s*bottom: 12px;\s*inset-inline: 0;\s*margin-inline: auto/)
    expect(css).toMatch(/\[data-colliding=true\]/)
    expect(css).toMatch(/\[data-bumped=true\]/)
    expect(css).toMatch(/\.floating-panel-controls\s*\{[^}]*\}/)
    expect(css.match(/\.floating-panel-controls\s*\{[^}]*\}/)?.[0]).not.toMatch(/border|background|shadow/)
  })

  it('persists panel collapse state per panel name', () => {
    const storage = new Map<string, string>()
    vi.stubGlobal('localStorage', { getItem: (key: string) => storage.get(key), setItem: storage.set.bind(storage) })
    expect(readPanelCollapsed('top-capsule')).toBe(false)
    expect(readPanelCollapsed('toolbar')).toBe(false)
    savePanelCollapsed('top-capsule', true)
    expect(readPanelCollapsed('top-capsule')).toBe(true)
    expect(readPanelCollapsed('toolbar')).toBe(false)
    savePanelCollapsed('toolbar', true)
    expect(readPanelCollapsed('toolbar')).toBe(true)
  })
})

describe('floating panel collision avoidance', () => {
  const bounds = { width: 1200, height: 800 }
  const topBar = { id: 'top-capsule', x: 12, y: 12, width: 520, height: 48 }
  const bottomDock = { id: 'dock-0', x: 12, y: 748, width: 130, height: 40 }

  it('allows free movement when no obstacle overlaps', () => {
    const result = resolvePanelCollision({ x: 300, y: 200 }, { width: 320, height: 44 }, bounds, [topBar, bottomDock])
    expect(result).toEqual({ position: { x: 300, y: 200 }, collidedIds: [], impulse: null })
  })

  it('prevents overlapping another toolbar, slides along the barrier, and emits a collision impulse', () => {
    const draggedSize = { width: 320, height: 44 }
    const result = resolvePanelCollision(
      { x: 120, y: 40 },
      draggedSize,
      bounds,
      [topBar, bottomDock],
      { x: 120, y: 120 },
    )
    expect(result.collidedIds).toEqual(['top-capsule'])
    expect(result.impulse).not.toBeNull()
    expect(rectsOverlap({ ...result.position, ...draggedSize }, topBar, 8)).toBe(false)
    expect(result.position).toEqual({ x: 120, y: 68 })
  })

  it('keeps dragged panels from colliding with the bottom-left status dock', () => {
    const draggedSize = { width: 300, height: 44 }
    const result = resolvePanelCollision(
      { x: 20, y: 740 },
      draggedSize,
      bounds,
      [topBar, bottomDock],
      { x: 220, y: 740 },
    )
    expect(result.collidedIds).toEqual(['dock-0'])
    expect(rectsOverlap({ ...result.position, ...draggedSize }, bottomDock, 8)).toBe(false)
  })

  it('flips tooltips and style popovers to the unobstructed side when another toolbar blocks the preferred side', () => {
    const pane = { x: 0, y: 0, width: 1200, height: 800 }
    const topCapsule = { x: 12, y: 12, width: 680, height: 48 }
    // Drawing toolbar sits right below top-capsule; opening a style popover or tooltip upward would be occluded.
    const opacityButton = { x: 420, y: 74, width: 34, height: 34 }
    const popover = resolveOverlayPlacement({
      anchor: opacityButton,
      overlay: { width: 172, height: 46 },
      bounds: pane,
      obstacles: [topCapsule],
      preferredSide: 'top',
      align: 'center',
      offset: 10,
    })
    expect(popover.side).toBe('bottom')

    // When the drawing toolbar is docked near the bottom with clear space above, it stays on top.
    const bottomButton = { x: 420, y: 744, width: 34, height: 34 }
    const dockedPopover = resolveOverlayPlacement({
      anchor: bottomButton,
      overlay: { width: 172, height: 46 },
      bounds: pane,
      obstacles: [topCapsule],
      preferredSide: 'top',
      align: 'center',
      offset: 10,
    })
    expect(dockedPopover.side).toBe('top')

    // Top-bar tooltip flips upward if another floating toolbar sits right underneath it and space above is clear.
    const floatedTopButton = { x: 240, y: 120, width: 32, height: 32 }
    const toolbarBelow = { x: 120, y: 164, width: 420, height: 44 }
    const tooltip = resolveOverlayPlacement({
      anchor: floatedTopButton,
      overlay: { width: 96, height: 28 },
      bounds: pane,
      obstacles: [toolbarBelow],
      preferredSide: 'bottom',
      align: 'center',
      offset: 12,
    })
    expect(tooltip.side).toBe('top')

    // When a sibling popover (e.g. S/M/L/XL) is open above a bottom-docked toolbar and the user
    // hovers an adjacent button ("填充"), the tooltip slides horizontally clear of the popover.
    const openSizePopover = { x: 455, y: 690, width: 154, height: 44 }
    const fillButton = { x: 416, y: 744, width: 34, height: 34 }
    const adjacentTooltip = resolveOverlayPlacement({
      anchor: fillButton,
      overlay: { width: 42, height: 26 },
      bounds: pane,
      obstacles: [openSizePopover],
      preferredSide: 'bottom',
      align: 'center',
      offset: 12,
    })
    expect(adjacentTooltip.side).toBe('top')
    const tooltipAbsX = fillButton.x + adjacentTooltip.left
    expect(tooltipAbsX + 42).toBeLessThanOrEqual(openSizePopover.x - 4)
  })
})
