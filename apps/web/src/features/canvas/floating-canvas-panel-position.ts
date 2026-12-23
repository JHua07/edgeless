type Point = { x: number, y: number }
type Size = { width: number, height: number }
export type PanelName = 'toolbar' | 'style-panel' | 'top-capsule'
export type PanelPosition = Point & { pinned: boolean }

const docked: PanelPosition = { pinned: true, x: 0, y: 0 }
const margin = 8
const storageKey = (name: PanelName) => `edgeless:canvas-panel:${name}`
const collapsedKey = (name: PanelName) => `edgeless:canvas-panel:${name}:collapsed`

export function readPanelPosition(name: PanelName): PanelPosition {
  try {
    const stored = globalThis.localStorage?.getItem(storageKey(name))
    if (stored) {
      const value = JSON.parse(stored)
      if (typeof value?.pinned === 'boolean' && Number.isFinite(value.x) && Number.isFinite(value.y)) {
        return { pinned: value.pinned, x: value.x, y: value.y }
      }
    }
  } catch {
    // Storage can be disabled or contain stale data.
  }
  return docked
}

export function savePanelPosition(name: PanelName, position: PanelPosition) {
  try {
    globalThis.localStorage?.setItem(storageKey(name), JSON.stringify(position))
  } catch {
    // The panel remains usable if storage is unavailable.
  }
}

export function readPanelCollapsed(name: PanelName): boolean {
  try {
    return globalThis.localStorage?.getItem(collapsedKey(name)) === 'true'
  } catch {
    return false
  }
}

export function savePanelCollapsed(name: PanelName, collapsed: boolean) {
  try {
    globalThis.localStorage?.setItem(collapsedKey(name), String(collapsed))
  } catch {
    // Optional preference.
  }
}

export function clampPanelPosition(point: Point, panel: Size, bounds: Size): Point {
  return {
    x: Math.max(margin, Math.min(point.x, Math.max(margin, bounds.width - panel.width - margin))),
    y: Math.max(margin, Math.min(point.y, Math.max(margin, bounds.height - panel.height - margin))),
  }
}

export function togglePanelPin(position: PanelPosition, dock: Point): PanelPosition {
  return position.pinned ? { ...dock, pinned: false } : docked
}

export function getPanelDragPosition(origin: Point, start: Point, pointer: Point, dragging: boolean): PanelPosition | null {
  const dx = pointer.x - start.x
  const dy = pointer.y - start.y
  if (!dragging && Math.hypot(dx, dy) <= 3) return null
  return { pinned: false, x: origin.x + dx, y: origin.y + dy }
}
