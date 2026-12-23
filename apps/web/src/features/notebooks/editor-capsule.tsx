import { useEffect, useId, useLayoutEffect, useRef, useState } from 'react'
import type { ComponentProps, ReactNode } from 'react'
import { collectOverlayObstacles, PANEL_LAYOUT_EVENT, resolveOverlayPlacement } from '../canvas/floating-panel-collision'

function placeCapsuleOverlay(anchor: HTMLElement, overlay: HTMLElement, align: 'start' | 'center' | 'end') {
  const pane = anchor.closest('.editor-pane')
  if (!pane) return
  const bounds = pane.getBoundingClientRect()
  const rect = anchor.getBoundingClientRect()
  const width = overlay.offsetWidth
  const height = Math.max(overlay.offsetHeight, overlay.scrollHeight)
  const placement = resolveOverlayPlacement({
    anchor: { x: rect.left, y: rect.top, width: rect.width, height: rect.height },
    overlay: { width, height },
    bounds: { x: bounds.left, y: bounds.top, width: bounds.width, height: bounds.height },
    obstacles: collectOverlayObstacles(anchor, overlay),
    preferredSide: 'bottom',
    align,
    offset: 12,
  })
  overlay.dataset.side = placement.side
  overlay.style.setProperty('--capsule-overlay-left', `${placement.left}px`)
  overlay.style.setProperty('--capsule-overlay-height', `${placement.maxHeight}px`)
}

export function CapsuleTooltip({ label, children }: { label: string, children: ReactNode }) {
  const tooltip = useRef<HTMLSpanElement>(null)
  function place(anchor: HTMLSpanElement) {
    if (tooltip.current?.offsetWidth) placeCapsuleOverlay(anchor, tooltip.current, 'center')
  }
  return <span className="capsule-tooltip-anchor" onPointerEnter={event => place(event.currentTarget)}
    onFocus={event => place(event.currentTarget)}>
    {children}
    <span ref={tooltip} className="capsule-tooltip" role="tooltip" aria-hidden="true">{label}</span>
  </span>
}

export function CapsuleButton({ label, disabled, className, children, onClick, ...props }: Omit<ComponentProps<'button'>, 'aria-label'> & {
  label: string
}) {
  return <CapsuleTooltip label={label}>
    <button {...props} type="button" aria-label={label} aria-disabled={disabled || undefined}
      className={`capsule-button${className ? ` ${className}` : ''}`}
      onClick={disabled ? undefined : onClick}>{children}</button>
  </CapsuleTooltip>
}

export function CapsulePopover({ label, icon, align, className, buttonClassName, children }: {
  label: string
  icon: ReactNode
  align?: 'end'
  buttonClassName?: string
  className: string
  children: (close: () => void) => ReactNode
}) {
  const [open, setOpen] = useState(false)
  const id = useId()
  const root = useRef<HTMLDivElement>(null)
  const trigger = useRef<HTMLButtonElement>(null)
  const overlay = useRef<HTMLDivElement>(null)

  useEffect(() => {
    if (!open) return
    function dismiss(event: PointerEvent) {
      if (event.target instanceof Node && !root.current?.contains(event.target)) setOpen(false)
    }
    document.addEventListener('pointerdown', dismiss, true)
    return () => document.removeEventListener('pointerdown', dismiss, true)
  }, [open])

  useLayoutEffect(() => {
    const anchor = root.current
    const menu = overlay.current
    if (!open || !anchor || !menu) return
    const alignment = align ?? (className === 'capsule-paper-options' ? 'center' : 'start')
    const place = () => placeCapsuleOverlay(anchor, menu, alignment)
    place()
    const observer = new ResizeObserver(place)
    const pane = anchor.closest('.editor-pane')
    observer.observe(pane ?? anchor)
    observer.observe(menu)
    pane?.addEventListener(PANEL_LAYOUT_EVENT, place)
    return () => {
      observer.disconnect()
      pane?.removeEventListener(PANEL_LAYOUT_EVENT, place)
    }
  }, [align, className, open])

  function close() {
    setOpen(false)
    trigger.current?.focus()
  }

  return <div className="capsule-popover-anchor" ref={root}
    onBlur={event => {
      if (!event.currentTarget.contains(event.relatedTarget)) setOpen(false)
    }}
    onKeyDown={event => {
      if (event.key === 'Escape' && open) {
        event.preventDefault()
        event.stopPropagation()
        close()
      }
    }}>
    <CapsuleButton ref={trigger} className={buttonClassName} label={label} aria-expanded={open} aria-controls={open ? id : undefined}
      onClick={() => setOpen(!open)}>{icon}</CapsuleButton>
    {open && <div ref={overlay} className={`capsule-popover ${className}`} data-align={align} id={id} role="group" aria-label={label}>
      {children(close)}
    </div>}
  </div>
}
