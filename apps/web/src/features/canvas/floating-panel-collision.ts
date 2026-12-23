export type Rect = { x: number, y: number, width: number, height: number }
export type Obstacle = Rect & { id: string }
type Point = { x: number, y: number }
type Size = { width: number, height: number }

export const PANEL_EDGE_MARGIN = 8
export const PANEL_COLLISION_GAP = 8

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
