import { AudioLines, File, FileImage, FileText, Film } from 'lucide-react'

export const maxAssetSize = 20 * 1024 * 1024

export function formatBytes(bytes: number) {
  if (bytes < 1024) return `${bytes} B`
  const units = ['KiB', 'MiB', 'GiB', 'TiB']
  const index = Math.min(Math.floor(Math.log(bytes) / Math.log(1024)) - 1, units.length - 1)
  return `${(bytes / 1024 ** (index + 1)).toLocaleString('zh-CN', { maximumFractionDigits: 1 })} ${units[index]}`
}

export function fileIcon(mime: string) {
  if (mime.startsWith('image/')) return FileImage
  if (mime.startsWith('audio/')) return AudioLines
  if (mime.startsWith('video/')) return Film
  if (mime.startsWith('text/') || mime === 'application/pdf') return FileText
  return File
}

export function assetMarkdown(name: string, url: string, image = true) {
  return `${image ? '!' : ''}[${name.replace(/[\r\n]/g, ' ').replace(/[\\[\]]/g, '\\$&')}](${url})`
}

const dateTime = new Intl.DateTimeFormat('zh-CN', { dateStyle: 'medium', timeStyle: 'short' })
export const formatTime = (value: number) => dateTime.format(value)
