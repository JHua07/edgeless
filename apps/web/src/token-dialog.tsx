import * as Dialog from '@radix-ui/react-dialog'
import { Copy, X } from 'lucide-react'
import { useRef, useState } from 'react'

export function TokenDialog({ token, onClose, restoreFocus }: {
  token: string | null
  onClose: () => void
  restoreFocus: () => void
}) {
  const [copyMessage, setCopyMessage] = useState('')
  const tokenInput = useRef<HTMLInputElement>(null)

  async function copy() {
    if (!token) return
    try {
      await navigator.clipboard.writeText(token)
      setCopyMessage('已复制')
    } catch {
      tokenInput.current?.focus()
      tokenInput.current?.select()
      setCopyMessage('无法自动复制，请手动复制已选中的令牌。')
    }
  }

  return (
    <Dialog.Root open={token !== null} onOpenChange={open => { if (!open) onClose() }}>
      <Dialog.Portal>
        <Dialog.Overlay className="dialog-overlay" />
        <Dialog.Content className="dialog" onPointerDownOutside={event => event.preventDefault()} onCloseAutoFocus={event => {
          event.preventDefault()
          restoreFocus()
        }}>
          <Dialog.Title>API 令牌已创建</Dialog.Title>
          <Dialog.Description>请立即复制并妥善保管。关闭此窗口后，令牌将无法再次查看。</Dialog.Description>
          <Dialog.Close asChild><button className="icon-button dialog-close" aria-label="关闭"><X size={19} aria-hidden="true" /></button></Dialog.Close>
          <div className="token-form">
            <input className="token-value" ref={tokenInput} aria-label="新令牌" readOnly value={token ?? ''} spellCheck={false} />
            <button className="button primary" onClick={() => void copy()}><Copy size={16} aria-hidden="true" />复制</button>
          </div>
          <p className="copy-message" role="status">{copyMessage}</p>
          <Dialog.Close asChild><button className="button">完成</button></Dialog.Close>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  )
}
