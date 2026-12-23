import { GlancePreview } from './glance-preview'

export function MediaPreview({ id, name, mime, size, onClose }: {
  id: string; name: string; mime: string; size?: number | null; onClose: () => void
}) {
  return <GlancePreview id={id} name={name} mime={mime} size={size} onClose={onClose} />
}
