import * as Dialog from '@radix-ui/react-dialog'
import type { ReactNode } from 'react'

export function WorkspaceDialog({ title, description, returnFocus, close, busy, children }: {
  title: string
  description?: string
  returnFocus?: HTMLElement | null
  close: () => void
  busy?: boolean
  children: ReactNode
}) {
  return (
    <Dialog.Root open onOpenChange={open => { if (!open && !busy) close() }}>
      <Dialog.Portal>
        <Dialog.Overlay className="dialog-overlay" />
        <Dialog.Content className="dialog" {...(description ? {} : { 'aria-describedby': undefined })}
          onCloseAutoFocus={event => {
            event.preventDefault()
            const target = returnFocus?.isConnected ? returnFocus : document.querySelector<HTMLElement>('.main-pane')
            target?.focus()
          }}>
          <Dialog.Title>{title}</Dialog.Title>
          {description && <Dialog.Description>{description}</Dialog.Description>}
          {children}
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  )
}
