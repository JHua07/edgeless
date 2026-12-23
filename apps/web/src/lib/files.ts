import { File, FileAudio, FileCode2, FileImage, FileJson, FileSpreadsheet, FileText, FileVideo, Presentation } from 'lucide-react'
import { classifyDocument } from './document-preview'

export const maxAssetSize = 20 * 1024 * 1024

export function formatBytes(bytes: number) {
  if (bytes < 1024) return `${bytes} B`
  const units = ['KiB', 'MiB', 'GiB', 'TiB']
  const index = Math.min(Math.floor(Math.log(bytes) / Math.log(1024)) - 1, units.length - 1)
  return `${(bytes / 1024 ** (index + 1)).toLocaleString('zh-CN', { maximumFractionDigits: 1 })} ${units[index]}`
}

export function fileIcon(mime: string, fileName = '') {
  switch (classifyDocument(fileName, mime)) {
    case 'image': return FileImage
    case 'audio': return FileAudio
    case 'video': return FileVideo
    case 'xlsx': case 'xls': case 'csv': return FileSpreadsheet
    case 'pptx': case 'ppt': return Presentation
    case 'json': return FileJson
    case 'markdown': return FileCode2
    case 'text': return /\.(txt|log)$/i.test(fileName) || !fileName ? FileText : FileCode2
    case 'pdf': case 'docx': case 'doc': return FileText
    default: return File
  }
}

export function assetMarkdown(name: string, url: string, image = true) {
  return `${image ? '!' : ''}[${name.replace(/[\r\n]/g, ' ').replace(/[\\[\]]/g, '\\$&')}](${url})`
}

const dateTime = new Intl.DateTimeFormat('zh-CN', { dateStyle: 'medium', timeStyle: 'short' })
export const formatTime = (value: number) => dateTime.format(value)
