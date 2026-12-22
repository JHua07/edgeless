import * as Dialog from '@radix-ui/react-dialog'
import { X } from 'lucide-react'
import { api } from '../api'

export function MediaPreview({ id, name, mime, onClose }: {
  id: string; name: string; mime: string; onClose: () => void
}) {
  const image = mime.startsWith('image/')
  const src = api.assetContentUrl(id, image ? 'preview' : 'raw')
  return (
    <Dialog.Root open onOpenChange={open => { if (!open) onClose() }}>
      <Dialog.Portal>
        <Dialog.Overlay className="dialog-overlay" />
        <Dialog.Content className="dialog media-dialog">
          <Dialog.Title>{name}</Dialog.Title>
          <Dialog.Description className="sr-only">文件预览</Dialog.Description>
          <Dialog.Close asChild><button type="button" className="icon-button dialog-close" aria-label="关闭预览"><X size={18} /></button></Dialog.Close>
          {image ? <img src={src} alt={name} />
            : mime.startsWith('audio/') ? <audio src={src} controls aria-label={name} />
            : <video src={src} controls aria-label={name} />}
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  )
}
