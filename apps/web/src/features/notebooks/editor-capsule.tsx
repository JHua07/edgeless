import { useEffect, useId, useLayoutEffect, useRef, useState } from 'react'
import type { ComponentProps, ReactNode } from 'react'

function placeCapsuleOverlay(anchor: HTMLElement, overlay: HTMLElement, align: 'start' | 'center' | 'end') {
  const pane = anchor.closest('.editor-pane')
  if (!pane) return
  const bounds = pane.getBoundingClientRect()
  const rect = anchor.getBoundingClientRect()
  const width = overlay.offsetWidth
  const preferred = align === 'end' ? rect.width - width : align === 'center' ? (rect.width - width) / 2 : 0
  const left = Math.max(bounds.left + 8 - rect.left, Math.min(preferred, bounds.right - 8 - rect.left - width))
  const below = bounds.bottom - rect.bottom - 20
  const above = rect.top - bounds.top - 20
  const flip = overlay.scrollHeight + 2 > below && above > below
  overlay.dataset.side = flip ? 'top' : 'bottom'
  overlay.style.setProperty('--capsule-overlay-left', `${left}px`)
  overlay.style.setProperty('--capsule-overlay-height', `${Math.max(0, flip ? above : below)}px`)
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
    observer.observe(anchor.closest('.editor-pane') ?? anchor)
    observer.observe(menu)
    return () => observer.disconnect()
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
