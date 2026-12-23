import { GripVertical, Pin, PinOff } from 'lucide-react'
import { useLayoutEffect, useRef, useState } from 'react'
import type { PointerEvent, ReactNode } from 'react'
import {
  clampPanelPosition, getPanelDragPosition, readPanelPosition, savePanelPosition, togglePanelPin,
} from './floating-canvas-panel-position'
import type { PanelName, PanelPosition } from './floating-canvas-panel-position'
import './floating-canvas-panel.css'

const gripLabels = {
  toolbar: '按住拖动工具栏，双击固定归位',
  'style-panel': '按住拖动样式面板，双击固定归位',
  'top-capsule': '按住拖动笔记本工具栏，双击固定归位',
} satisfies Record<PanelName, string>

export function FloatingCanvasPanel({ name, className, children, onCanvasPointer }: {
  name: PanelName
  className?: string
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
  }>(null)
  const [dragging, setDragging] = useState(false)
  const snapFrom = useRef<DOMRect>(null)
  const snapAnimation = useRef<Animation>(null)

  function measure() {
    const element = panel.current!
    const layout = element.offsetParent ?? element
    return { bounds: layout.getBoundingClientRect(), rect: element.getBoundingClientRect() }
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
    function clamp() {
      const previous = currentPosition.current
      if (!element || previous.pinned) return
      const point = clampPanelPosition(previous, element.getBoundingClientRect(), layout.getBoundingClientRect())
      if (point.x === previous.x && point.y === previous.y) return
      const next = { ...point, pinned: false }
      currentPosition.current = next
      setPosition(next)
      if (!drag.current?.moved) savePanelPosition(name, next)
    }
    clamp()
    const observer = new ResizeObserver(clamp)
    observer.observe(layout)
    observer.observe(element)
    window.addEventListener('resize', clamp)
    return () => {
      observer.disconnect()
      window.removeEventListener('resize', clamp)
      if (drag.current?.moved) savePanelPosition(name, currentPosition.current)
    }
  }, [name])

  useLayoutEffect(() => {
    const previous = snapFrom.current
    const element = panel.current
    snapFrom.current = null
    if (!position.pinned || !previous || !element || window.matchMedia('(prefers-reduced-motion: reduce)').matches) return
    const dock = element.getBoundingClientRect()
    snapAnimation.current = element.animate([
      { transform: `translate(${previous.left - dock.left}px, ${previous.top - dock.top}px)` },
      { transform: 'translate(0, 0)' },
    ], { duration: 180, easing: 'cubic-bezier(0.22, 1, 0.36, 1)' })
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
    }
    event.currentTarget.setPointerCapture(event.pointerId)
  }

  function moveDrag(event: PointerEvent<HTMLButtonElement>) {
    shield(event)
    const session = drag.current
    if (session?.pointerId !== event.pointerId) return
    const next = getPanelDragPosition(session.origin, session.start, { x: event.clientX, y: event.clientY }, session.moved)
    if (!next) return
    const { bounds, rect } = measure()
    session.moved = true
    setDragging(true)
    update({ ...clampPanelPosition(next, rect, bounds), pinned: false }, false)
  }

  function endDrag(event: PointerEvent<HTMLButtonElement>) {
    shield(event)
    const session = drag.current
    if (session?.pointerId !== event.pointerId) return
    drag.current = null
    if (event.currentTarget.hasPointerCapture(event.pointerId)) event.currentTarget.releasePointerCapture(event.pointerId)
    if (session.moved) savePanelPosition(name, currentPosition.current)
    setDragging(false)
  }

  function togglePin() {
    const { bounds, rect } = measure()
    const dock = clampPanelPosition({ x: rect.left - bounds.left, y: rect.top - bounds.top }, rect, bounds)
    const next = togglePanelPin(currentPosition.current, dock)
    if (next.pinned) snapFrom.current = rect
    update(next, true)
  }

  const PinIcon = position.pinned ? Pin : PinOff
  const pinLabel = position.pinned ? '已固定（点击解锁自由拖动）' : '自由浮动（点击固定回默认位置）'
  const gripLabel = gripLabels[name]

  return <div className={className ? `floating-canvas-panel ${className}` : 'floating-canvas-panel'} ref={panel}
    role={name === 'top-capsule' ? 'group' : undefined} aria-label={name === 'top-capsule' ? '笔记本工具' : undefined} data-panel={name} data-pinned={position.pinned}
    data-dragging={dragging} style={position.pinned ? undefined : { left: position.x, top: position.y }}>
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
