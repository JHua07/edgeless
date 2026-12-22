import { isUtf8 } from 'node:buffer'
import { fileTypeFromBuffer } from 'file-type'
import sharp from 'sharp'

sharp.concurrency(1)
sharp.cache(false)

const raster = new Set(['image/jpeg', 'image/png', 'image/webp', 'image/avif', 'image/tiff'])
const inputOptions = { limitInputPixels: 36_000_000 }

export const isRasterMime = (mime: string) => raster.has(mime) || mime === 'image/gif'

function isSvg(text: string) {
  // Consume each XML preamble item once, even for long runs of comments.
  const preamble = /\s*(?:<\?xml\b[^]*?\?>|<!--[^]*?-->|<!DOCTYPE\s+svg\b[^>]*>)/iy
  let offset = 0
  while (preamble.test(text)) offset = preamble.lastIndex
  return /^\s*<svg(?=[\s/>])/i.test(text.slice(offset))
}

export async function sniff(buffer: Buffer) {
  // Truncated signatures can cause the detector to run out of input.
  const detected = await fileTypeFromBuffer(buffer).catch(() => undefined)
  if (detected && detected.ext !== 'xml') return detected.mime
  if (isUtf8(buffer)) {
    const text = buffer.toString()
    if (isSvg(text)) return 'image/svg+xml'
    if (!/[\x00-\x08\x0b\x0e-\x1f\x7f]/.test(text)) return detected?.mime ?? 'text/plain'
  }
  return 'application/octet-stream'
}

export async function processAsset(buffer: Buffer) {
  const mime = await sniff(buffer)
  // Never pass SVG to a renderer. Keep attachments and unsupported formats byte-exact.
  if (!isRasterMime(mime)) {
    return { mime, width: null, height: null, preview: null, thumb: null }
  }

  // Decode the first frame only. Sharp drops EXIF by default on re-encoding.
  const { autoOrient: { width, height } } = await sharp(buffer, inputOptions).metadata()
  const webp = (size: number, quality: number) => sharp(buffer, inputOptions).rotate()
    .resize({ width: size, height: size, fit: 'inside', withoutEnlargement: true })
    .webp({ quality }).toBuffer()
  const preview = mime === 'image/gif' ? null : await webp(1600, 82)
  const thumb = await webp(320, 75)
  return { mime, width, height, preview, thumb }
}
