export type Rect = { x: number, y: number, width: number, height: number }
export type Obstacle = Rect & { id: string }
type Point = { x: number, y: number }
type Size = { width: number, height: number }

export const PANEL_EDGE_MARGIN = 8
export const PANEL_COLLISION_GAP = 8
export const PANEL_LAYOUT_EVENT = 'edgeless:panel-layout-change'

export type CollisionResult = {
  position: Point
  collidedIds: string[]
  impulse: { dx: number, dy: number } | null
}

function clampToBounds(point: Point, size: Size, bounds: Size, margin = PANEL_EDGE_MARGIN): Point {
  return {
    x: Math.max(margin, Math.min(point.x, Math.max(margin, bounds.width - size.width - margin))),
    y: Math.max(margin, Math.min(point.y, Math.max(margin, bounds.height - size.height - margin))),
  }
}

export function rectsOverlap(a: Rect, b: Rect, gap = PANEL_COLLISION_GAP): boolean {
  return (
    a.x < b.x + b.width + gap &&
    a.x + a.width + gap > b.x &&
    a.y < b.y + b.height + gap &&
    a.y + a.height + gap > b.y
  )
}

function withinBounds(point: Point, size: Size, bounds: Size, margin = PANEL_EDGE_MARGIN): boolean {
  return (
    point.x >= margin - 0.5 &&
    point.y >= margin - 0.5 &&
    point.x + size.width <= bounds.width - margin + 0.5 &&
    point.y + size.height <= bounds.height - margin + 0.5
  )
}

function overlapsAny(point: Point, size: Size, obstacles: readonly Obstacle[], gap: number): Obstacle[] {
  const box: Rect = { x: point.x, y: point.y, width: size.width, height: size.height }
  return obstacles.filter(obstacle => rectsOverlap(box, obstacle, gap))
}

function unitVector(from: Point, to: Point): { dx: number, dy: number } {
  const dx = to.x - from.x
  const dy = to.y - from.y
  const length = Math.hypot(dx, dy)
  if (length < 0.001) return { dx: 0, dy: -1 }
  return { dx: dx / length, dy: dy / length }
}

export function resolvePanelCollision(
  proposed: Point,
  size: Size,
  bounds: Size,
  obstacles: readonly Obstacle[],
  previous?: Point,
  gap = PANEL_COLLISION_GAP,
): CollisionResult {
  const clamped = clampToBounds(proposed, size, bounds)
  const validObstacles = obstacles.filter(obs => obs.width > 0 && obs.height > 0)
  const hits = overlapsAny(clamped, size, validObstacles, gap)
  if (!hits.length) return { position: clamped, collidedIds: [], impulse: null }

  const collidedIds = hits.map(obs => obs.id)
  const primary = hits[0]!
  const primaryCenter = { x: primary.x + primary.width / 2, y: primary.y + primary.height / 2 }
  const draggedCenter = { x: clamped.x + size.width / 2, y: clamped.y + size.height / 2 }
  // Direction from dragged panel toward obstacle for bumper animation.
  const impulse = unitVector(draggedCenter, primaryCenter)

  const candidates: Point[] = []
  const pushCandidate = (x: number, y: number) => {
    const pt = clampToBounds({ x, y }, size, bounds)
    if (withinBounds(pt, size, bounds) && overlapsAny(pt, size, validObstacles, gap).length === 0) {
      candidates.push(pt)
    }
  }

  for (const obs of hits) {
    const leftEdge = obs.x - gap - size.width
    const rightEdge = obs.x + obs.width + gap
    const topEdge = obs.y - gap - size.height
    const bottomEdge = obs.y + obs.height + gap

    // Axis-separated slides against each edge of the colliding obstacle.
    pushCandidate(clamped.x, topEdge)
    pushCandidate(clamped.x, bottomEdge)
    pushCandidate(leftEdge, clamped.y)
    pushCandidate(rightEdge, clamped.y)

    if (previous) {
      pushCandidate(previous.x, topEdge)
      pushCandidate(previous.x, bottomEdge)
      pushCandidate(leftEdge, previous.y)
      pushCandidate(rightEdge, previous.y)
    }

    // Corner escapes around the obstacle.
    pushCandidate(leftEdge, topEdge)
    pushCandidate(rightEdge, topEdge)
    pushCandidate(leftEdge, bottomEdge)
    pushCandidate(rightEdge, bottomEdge)
  }

  // Also check combinations against all obstacles when multiple blocks are nearby.
  if (!candidates.length && validObstacles.length > 1) {
    const xs = new Set<number>([PANEL_EDGE_MARGIN, bounds.width - size.width - PANEL_EDGE_MARGIN, clamped.x])
    const ys = new Set<number>([PANEL_EDGE_MARGIN, bounds.height - size.height - PANEL_EDGE_MARGIN, clamped.y])
    for (const obs of validObstacles) {
      xs.add(obs.x - gap - size.width)
      xs.add(obs.x + obs.width + gap)
      ys.add(obs.y - gap - size.height)
      ys.add(obs.y + obs.height + gap)
    }
    for (const x of xs) {
      for (const y of ys) pushCandidate(x, y)
    }
  }

  if (candidates.length) {
    let best = candidates[0]!
    let bestDist = Math.hypot(best.x - clamped.x, best.y - clamped.y)
    for (let i = 1; i < candidates.length; i++) {
      const candidate = candidates[i]!
      const dist = Math.hypot(candidate.x - clamped.x, candidate.y - clamped.y)
      if (dist < bestDist) {
        best = candidate
        bestDist = dist
      }
    }
    return { position: best, collidedIds, impulse }
  }

  if (previous) {
    const clampedPrev = clampToBounds(previous, size, bounds)
    if (overlapsAny(clampedPrev, size, validObstacles, gap).length === 0) {
      return { position: clampedPrev, collidedIds, impulse }
    }
  }

  return { position: clamped, collidedIds, impulse }
}

export function collectPanelObstacles(
  self: HTMLElement,
  boundsRect: DOMRect,
): { obstacles: Obstacle[], elements: Map<string, HTMLElement> } {
  const container = self.closest('.editor-pane')
  const obstacles: Obstacle[] = []
  const elements = new Map<string, HTMLElement>()
  if (!container) return { obstacles, elements }

  const nodes = container.querySelectorAll<HTMLElement>('[data-panel], .canvas-bottom-left-dock')
  nodes.forEach((node, index) => {
    if (node === self || self.contains(node) || node.contains(self)) return
    const rect = node.getBoundingClientRect()
    if (rect.width <= 0 || rect.height <= 0) return
    const id = node.dataset.panel || `dock-${index}`
    obstacles.push({
      id,
      x: rect.left - boundsRect.left,
      y: rect.top - boundsRect.top,
      width: rect.width,
      height: rect.height,
    })
    elements.set(id, node)
  })
  return { obstacles, elements }
}

export type OverlayPlacement = {
  side: 'top' | 'bottom'
  left: number
  maxHeight: number
}

function intersectionArea(a: Rect, b: Rect, pad = 4): number {
  const xOverlap = Math.max(0, Math.min(a.x + a.width, b.x + b.width + pad) - Math.max(a.x, b.x - pad))
  const yOverlap = Math.max(0, Math.min(a.y + a.height, b.y + b.height + pad) - Math.max(a.y, b.y - pad))
  return xOverlap * yOverlap
}

export function resolveOverlayPlacement({
  anchor,
  overlay,
  bounds,
  obstacles,
  preferredSide,
  align,
  offset = 10,
}: {
  anchor: Rect
  overlay: Size
  bounds: Rect
  obstacles: readonly Rect[]
  preferredSide: 'top' | 'bottom'
  align: 'start' | 'center' | 'end'
  offset?: number
}): OverlayPlacement {
  const preferredLeft = align === 'end'
    ? anchor.x + anchor.width - overlay.width
    : align === 'center'
      ? anchor.x + (anchor.width - overlay.width) / 2
      : anchor.x
  const clampX = (x: number) => Math.max(
    bounds.x + PANEL_EDGE_MARGIN,
    Math.min(x, Math.max(bounds.x + PANEL_EDGE_MARGIN, bounds.x + bounds.width - PANEL_EDGE_MARGIN - overlay.width)),
  )
  const clampedX = clampX(preferredLeft)

  const evaluateAt = (side: 'top' | 'bottom', x: number) => {
    const rawY = side === 'bottom'
      ? anchor.y + anchor.height + offset
      : anchor.y - offset - overlay.height
    const box: Rect = { x, y: rawY, width: overlay.width, height: overlay.height }

    let limit = side === 'bottom'
      ? bounds.y + bounds.height - PANEL_EDGE_MARGIN
      : bounds.y + PANEL_EDGE_MARGIN
    let blockedArea = 0
    const blocking: Rect[] = []

    for (const obs of obstacles) {
      if (obs.width <= 0 || obs.height <= 0) continue
      const horizOverlap = box.x < obs.x + obs.width + 4 && box.x + box.width + 4 > obs.x
      if (horizOverlap) {
        if (side === 'bottom' && obs.y >= anchor.y + anchor.height - 2) {
          limit = Math.min(limit, obs.y - 6)
        } else if (side === 'top' && obs.y + obs.height <= anchor.y + 2) {
          limit = Math.max(limit, obs.y + obs.height + 6)
        }
      }
      const area = intersectionArea(box, obs, 4)
      if (area > 0) {
        blockedArea += area
        blocking.push(obs)
      }
    }

    const available = side === 'bottom'
      ? limit - (anchor.y + anchor.height + offset)
      : (anchor.y - offset) - limit
    const fitsBounds = side === 'bottom'
      ? rawY + overlay.height <= bounds.y + bounds.height - PANEL_EDGE_MARGIN + 0.5
      : rawY >= bounds.y + PANEL_EDGE_MARGIN - 0.5
    const clear = fitsBounds && blockedArea === 0 && available >= overlay.height - 1

    return { side, x, available: Math.max(0, available), fitsBounds, blockedArea, clear, blocking }
  }

  const primary = evaluateAt(preferredSide, clampedX)
  const alternate = evaluateAt(preferredSide === 'top' ? 'bottom' : 'top', clampedX)

  let chosen = primary
  if (!primary.clear) {
    if (alternate.clear) {
      chosen = alternate
    } else {
      // If both vertical sides are tight/blocked (e.g. pinned at bottom edge next to an open popover),
      // try sliding horizontally just outside the blocking obstacle on each side.
      const shifted: ReturnType<typeof evaluateAt>[] = []
      for (const base of [primary, alternate]) {
        if (!base.fitsBounds) continue
        for (const obs of base.blocking) {
          for (const candidateX of [clampX(obs.x - overlay.width - 6), clampX(obs.x + obs.width + 6)]) {
            const evaluated = evaluateAt(base.side, candidateX)
            if (evaluated.clear) shifted.push(evaluated)
          }
        }
      }
      if (shifted.length) {
        shifted.sort((a, b) => Math.abs(a.x - clampedX) - Math.abs(b.x - clampedX))
        chosen = shifted[0]!
      } else if (alternate.blockedArea < primary.blockedArea) {
        chosen = alternate
      } else if (alternate.blockedArea === primary.blockedArea && alternate.available > primary.available) {
        chosen = alternate
      }
    }
  }

  return {
    side: chosen.side,
    left: chosen.x - anchor.x,
    maxHeight: Math.max(0, chosen.available),
  }
}

export function collectOverlayObstacles(anchor: HTMLElement, selfOverlay?: HTMLElement | null): Rect[] {
  const container = anchor.closest('.editor-pane')
  if (!container) return []
  const hostPanel = anchor.closest<HTMLElement>('[data-panel], .canvas-bottom-left-dock')
  const hostPopoverAnchor = anchor.closest<HTMLElement>('.toolbar-style-anchor, .capsule-popover-anchor')
  const obstacles: Rect[] = []
  const nodes = container.querySelectorAll<HTMLElement>(
    '[data-panel], .canvas-bottom-left-dock, .toolbar-style-popover, .capsule-popover',
  )
  nodes.forEach(node => {
    if (node === selfOverlay || node === hostPanel || node.contains(anchor)) return
    if (hostPanel && (node.contains(hostPanel) || (node.matches('[data-panel], .canvas-bottom-left-dock') && hostPanel.contains(node)))) return
    if (hostPopoverAnchor && hostPopoverAnchor.contains(node)) return
    const rect = node.getBoundingClientRect()
    if (rect.width <= 0 || rect.height <= 0) return
    obstacles.push({ x: rect.left, y: rect.top, width: rect.width, height: rect.height })
  })
  return obstacles
}
