import { useEffect, useId, useRef, useState } from 'react'
import type { ComponentProps, ReactNode } from 'react'

export function CapsuleTooltip({ label, children }: { label: string, children: ReactNode }) {
  return <span className="capsule-tooltip-anchor">
    {children}
    <span className="capsule-tooltip" role="tooltip" aria-hidden="true">{label}</span>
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

export function CapsulePopover({ label, icon, align, className, children }: {
  label: string
  icon: ReactNode
  align?: 'end'
  className: string
  children: (close: () => void) => ReactNode
}) {
  const [open, setOpen] = useState(false)
  const id = useId()
  const root = useRef<HTMLDivElement>(null)
  const trigger = useRef<HTMLButtonElement>(null)

  useEffect(() => {
    if (!open) return
    function dismiss(event: PointerEvent) {
      if (event.target instanceof Node && !root.current?.contains(event.target)) setOpen(false)
    }
    document.addEventListener('pointerdown', dismiss)
    return () => document.removeEventListener('pointerdown', dismiss)
  }, [open])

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
    <CapsuleButton ref={trigger} label={label} aria-expanded={open} aria-controls={open ? id : undefined}
      onClick={() => setOpen(!open)}>{icon}</CapsuleButton>
    {open && <div className={`capsule-popover ${className}`} data-align={align} id={id} role="group" aria-label={label}>
      {children(close)}
    </div>}
  </div>
}
