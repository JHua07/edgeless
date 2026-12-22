import { EDGELESS_LINK_SHAPE_TYPE } from '@edgeless/shared'
import { createShapeId } from 'tldraw'
import type { Editor, VecLike } from 'tldraw'
import { api, HttpError } from '../../../../api'
import { linkCardSize } from './link-shape'

export async function insertLinkCard(editor: Editor, url: string, signal: AbortSignal,
  point = editor.getViewportPageBounds().center as VecLike) {
  if (editor.getIsReadonly() || signal.aborted) return
  const pageId = editor.getCurrentPageId()
  const preview = await api.unfurl(url, signal)
  if (signal.aborted || editor.isDisposed || editor.getIsReadonly() || !editor.getPage(pageId)) return

  const id = createShapeId()
  editor.run(() => {
    editor.markHistoryStoppingPoint('add link card')
    editor.createShape({ id, type: EDGELESS_LINK_SHAPE_TYPE, parentId: pageId,
      x: point.x - linkCardSize.w / 2, y: point.y - linkCardSize.h / 2,
      props: { ...preview, h: linkCardSize.h + (preview.imageAssetId ? 90 : 0) } })
    if (editor.getCurrentPageId() === pageId) editor.select(id)
  })
}

export function linkErrorMessage(error: unknown) {
  if (error instanceof HttpError && error.status === 400) {
    if (error.error?.code === 'SSRF_BLOCKED') return '此链接指向受限地址，无法添加链接卡片。'
    if (error.error?.code === 'INVALID_URL') return '请输入有效的 HTTP 或 HTTPS 链接。'
  }
  return '无法创建链接卡片，请稍后重试。'
}
