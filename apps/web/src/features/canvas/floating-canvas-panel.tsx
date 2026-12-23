import { GripVertical, Pin, PinOff } from 'lucide-react'
import { useLayoutEffect, useRef, useState } from 'react'
import type { PointerEvent, ReactNode } from 'react'
import {
  clampPanelPosition, getPanelDragPosition, readPanelPosition, savePanelPosition, togglePanelPin,
} from './floating-canvas-panel-position'
import type { PanelName, PanelPosition } from './floating-canvas-panel-position'
import { collectPanelObstacles, PANEL_LAYOUT_EVENT, resolvePanelCollision } from './floating-panel-collision'
import './floating-canvas-panel.css'

const gripLabels = {
  toolbar: '按住拖动绘图工具栏，双击固定归位',
  'style-panel': '按住拖动样式面板，双击固定归位',
  'top-capsule': '按住拖动笔记本工具栏，双击固定归位',
} satisfies Record<PanelName, string>

type CollisionAttribute = 'colliding' | 'bumped'
const bumpTimers = new WeakMap<HTMLElement, Partial<Record<CollisionAttribute, number>>>()

function triggerCollisionFeedback(element: HTMLElement, attr: 'colliding' | 'bumped', dx: number, dy: number) {
  const timers = bumpTimers.get(element) ?? {}
  const prev = timers[attr]
  if (prev !== undefined) window.clearTimeout(prev)
  element.style.setProperty('--bump-x', `${(dx * 5).toFixed(1)}px`)
  element.style.setProperty('--bump-y', `${(dy * 5).toFixed(1)}px`)
  delete element.dataset[attr]
  // Force reflow so rapid re-contacts replay the bounce cleanly.
  void element.offsetWidth
  element.dataset[attr] = 'true'
  timers[attr] = window.setTimeout(() => {
    delete element.dataset[attr]
    delete timers[attr]
  }, 340)
  bumpTimers.set(element, timers)
}

export function FloatingCanvasPanel({ name, className, collapsed, children, onCanvasPointer }: {
  name: PanelName
  className?: string
  collapsed?: boolean
  children: ReactNode
  onCanvasPointer?: (event: PointerEvent) => void
}) {
  const panel = useRef<HTMLDivElement>(null)
  const [position, setPosition] = useState(() => readPanelPosition(name))
  const currentPosition = useRef(position)
  const drag = useRef<{
    pointerId: number
    start: { x: number, y: number }
    origin: { x: number, y: number }
    moved: boolean
    lastPulseAt: number
    lastHitKey: string
  }>(null)
  const [dragging, setDragging] = useState(false)
  const snapFrom = useRef<DOMRect>(null)
  const snapAnimation = useRef<Animation>(null)

  function measure() {
    const element = panel.current!
    const layout = element.offsetParent ?? element
    return { element, bounds: layout.getBoundingClientRect(), rect: element.getBoundingClientRect() }
  }

  function notifySiblings(element: HTMLElement | null) {
    const pane = element?.closest?.('.editor-pane')
    if (pane && typeof CustomEvent !== 'undefined') {
      pane.dispatchEvent(new CustomEvent(PANEL_LAYOUT_EVENT, { detail: { source: name } }))
    }
  }

  function update(next: PanelPosition, persist: boolean) {
    currentPosition.current = next
    setPosition(next)
    if (persist) savePanelPosition(name, next)
  }

  useLayoutEffect(() => {
    const element = panel.current
    if (!element) return
    const layout = element.offsetParent ?? element
    const pane = element.closest?.('.editor-pane')
    const dock = pane?.querySelector('.canvas-bottom-left-dock')
    let frame = 0

    function resolveCurrent() {
      const previous = currentPosition.current
      if (!element) return
      const bounds = layout.getBoundingClientRect()
      const rect = element.getBoundingClientRect()
      const { obstacles } = collectPanelObstacles(element, bounds)

      if (previous.pinned) {
        // Even docked panels should never overlap another panel on narrow screens.
        const currentPoint = { x: rect.left - bounds.left, y: rect.top - bounds.top }
        const checked = resolvePanelCollision(currentPoint, rect, bounds, obstacles, currentPoint)
        if (checked.collidedIds.length && (Math.abs(checked.position.x - currentPoint.x) > 1 || Math.abs(checked.position.y - currentPoint.y) > 1)) {
          const nudged = { ...checked.position, pinned: false }
          currentPosition.current = nudged
          setPosition(nudged)
        }
        return
      }

      const resolved = resolvePanelCollision(previous, rect, bounds, obstacles, previous)
      const point = resolved.position
      if (point.x === previous.x && point.y === previous.y) return
      const next = { ...point, pinned: false }
      currentPosition.current = next
      setPosition(next)
      if (!drag.current?.moved) savePanelPosition(name, next)
    }

    function onSiblingLayout(event: Event) {
      const detail = (event as CustomEvent<{ source?: PanelName }>).detail
      if (detail?.source === name) return
      scheduleResolve()
    }

    function scheduleResolve() {
      if (!frame) frame = window.requestAnimationFrame(() => {
        frame = 0
        if (!drag.current) resolveCurrent()
      })
    }
    resolveCurrent()
    const observer = new ResizeObserver(() => {
      scheduleResolve()
      notifySiblings(element)
    })
    observer.observe(layout)
    observer.observe(element)
    if (dock) observer.observe(dock)
    window.addEventListener('resize', scheduleResolve)
    pane?.addEventListener(PANEL_LAYOUT_EVENT, onSiblingLayout)
    return () => {
      observer.disconnect()
      window.cancelAnimationFrame(frame)
      window.removeEventListener('resize', scheduleResolve)
      pane?.removeEventListener(PANEL_LAYOUT_EVENT, onSiblingLayout)
      if (drag.current?.moved) savePanelPosition(name, currentPosition.current)
    }
  }, [name, collapsed])

  useLayoutEffect(() => {
    if (!dragging) notifySiblings(panel.current)
  }, [position, dragging])

  useLayoutEffect(() => {
    const previous = snapFrom.current
    const element = panel.current
    snapFrom.current = null
    if (!position.pinned || !previous || !element || window.matchMedia?.('(prefers-reduced-motion: reduce)')?.matches) return
    const dock = element.getBoundingClientRect()
    snapAnimation.current = element.animate([
      { transform: `translate(${previous.left - dock.left}px, ${previous.top - dock.top}px)` },
      { transform: 'translate(0, 0)' },
    ], { duration: 180, easing: 'cubic-bezier(0.22, 1, 0.36, 1)' })
    notifySiblings(element)
    return () => snapAnimation.current?.cancel()
  }, [position.pinned])

  function shield(event: PointerEvent) {
    event.stopPropagation()
    onCanvasPointer?.(event)
  }

  function startDrag(event: PointerEvent<HTMLButtonElement>) {
    shield(event)
    if (event.button !== 0 || drag.current) return
    snapAnimation.current?.cancel()
    const { bounds, rect } = measure()
    drag.current = {
      pointerId: event.pointerId,
      start: { x: event.clientX, y: event.clientY },
      origin: { x: rect.left - bounds.left, y: rect.top - bounds.top },
      moved: false,
      lastPulseAt: 0,
      lastHitKey: '',
    }
    event.currentTarget.setPointerCapture(event.pointerId)
  }

  function moveDrag(event: PointerEvent<HTMLButtonElement>) {
    shield(event)
    const session = drag.current
    if (session?.pointerId !== event.pointerId) return
    const next = getPanelDragPosition(session.origin, session.start, { x: event.clientX, y: event.clientY }, session.moved)
    if (!next) return
    const { element, bounds, rect } = measure()
    session.moved = true
    setDragging(true)

    const { obstacles, elements } = typeof element.closest === 'function'
      ? collectPanelObstacles(element, bounds)
      : { obstacles: [], elements: new Map<string, HTMLElement>() }
    const previousPoint = currentPosition.current.pinned
      ? { x: rect.left - bounds.left, y: rect.top - bounds.top }
      : currentPosition.current
    const resolved = obstacles.length
      ? resolvePanelCollision(next, rect, bounds, obstacles, previousPoint)
      : { position: clampPanelPosition(next, rect, bounds), collidedIds: [], impulse: null }

    if (resolved.collidedIds.length && resolved.impulse) {
      const hitKey = resolved.collidedIds.join(',')
      const now = performance.now()
      if (hitKey !== session.lastHitKey || now - session.lastPulseAt > 260) {
        session.lastHitKey = hitKey
        session.lastPulseAt = now
        triggerCollisionFeedback(element, 'colliding', -resolved.impulse.dx, -resolved.impulse.dy)
        for (const id of resolved.collidedIds) {
          const target = elements.get(id)
          if (target) triggerCollisionFeedback(target, 'bumped', resolved.impulse.dx, resolved.impulse.dy)
        }
      }
    } else {
      session.lastHitKey = ''
    }

    update({ ...resolved.position, pinned: false }, false)
  }

  function endDrag(event: PointerEvent<HTMLButtonElement>) {
    shield(event)
    const session = drag.current
    if (session?.pointerId !== event.pointerId) return
    drag.current = null
    if (event.currentTarget.hasPointerCapture(event.pointerId)) event.currentTarget.releasePointerCapture(event.pointerId)
    if (session.moved) {
      savePanelPosition(name, currentPosition.current)
      notifySiblings(panel.current)
    }
    setDragging(false)
  }

  function togglePin() {
    const { element, bounds, rect } = measure()
    const dock = clampPanelPosition({ x: rect.left - bounds.left, y: rect.top - bounds.top }, rect, bounds)
    const next = togglePanelPin(currentPosition.current, dock)
    if (next.pinned) snapFrom.current = rect
    update(next, true)
    notifySiblings(element)
  }

  const PinIcon = position.pinned ? Pin : PinOff
  const pinLabel = position.pinned ? '已固定（点击解锁自由拖动）' : '自由浮动（点击固定回默认位置）'
  const gripLabel = gripLabels[name]

  return <div className={className ? `floating-canvas-panel ${className}` : 'floating-canvas-panel'} ref={panel}
    role={name === 'top-capsule' ? 'group' : undefined} aria-label={name === 'top-capsule' ? '笔记本工具' : undefined}
    data-panel={name} data-pinned={position.pinned} data-dragging={dragging}
    data-collapsed={collapsed ? 'true' : undefined}
    style={position.pinned ? undefined : { left: position.x, top: position.y }}>
    <div className="floating-panel-controls" onPointerDown={shield} onPointerMove={shield} onPointerUp={shield} onPointerCancel={shield}>
      <button type="button" className="floating-panel-grip" aria-label={gripLabel} title={gripLabel}
        onPointerDown={startDrag} onPointerMove={moveDrag} onPointerUp={endDrag} onPointerCancel={endDrag}
        onLostPointerCapture={endDrag} onDoubleClick={event => {
          event.stopPropagation()
          if (!currentPosition.current.pinned) togglePin()
        }} onClick={event => {
          if (event.detail === 0 && !currentPosition.current.pinned) togglePin()
        }}>
        {name === 'style-panel' ? <span className="floating-panel-grabber" aria-hidden="true" />
          : <GripVertical size={13} aria-hidden="true" />}
      </button>
      <button className="floating-panel-pin" type="button" aria-label={pinLabel} title={pinLabel} aria-pressed={position.pinned} onClick={togglePin}>
        <PinIcon size={13} aria-hidden="true" />
      </button>
    </div>
    {children}
  </div>
}
