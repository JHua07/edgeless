import { EDGELESS_MARKDOWN_SHAPE_TYPE, EDGELESS_MINDMAP_SHAPE_TYPE, EDGELESS_TABLE_SHAPE_TYPE } from '@edgeless/shared'
import { Download, GitFork, Link2, Table2 } from 'lucide-react'
import { useEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { createShapeId, useEditor, useToasts, useValue } from 'tldraw'
import type { VecLike } from 'tldraw'
import { WorkspaceDialog } from '../notebooks/workspace-dialog'
import { exportCanvas } from './canvas-export'
import type { CanvasExportFormat } from './canvas-export'
import { insertLinkCard, linkErrorMessage } from './shapes/link-card/link-actions'
import { markdownSize } from './shapes/markdown/markdown-shape'
import { addMindmapNode, insertMindmap, organizeMindmap, registerMindmapEffects } from './shapes/mindmap/mindmap-actions'
import { focusCanvas } from './shapes/shape-content'
import { tableSize } from './shapes/table/table-shape'

const exportFormats = ['png', 'svg', 'pdf'] as const

export function CanvasCommands({ target, title }: { target: HTMLElement | null, title: string }) {
  const editor = useEditor()
  const { addToast, removeToast } = useToasts()
  const selected = useValue('selected mindmap node', () => {
    const shape = editor.getOnlySelectedShape()
    return shape?.type === EDGELESS_MINDMAP_SHAPE_TYPE ? shape : null
  }, [editor])
  const readonly = useValue('canvas readonly', () => editor.getIsReadonly(), [editor])
  const linkTrigger = useRef<HTMLButtonElement>(null)
  const [linkUrl, setLinkUrl] = useState<string | null>(null)
  const [exporting, setExporting] = useState(false)
  const createLink = useRef<(url: string, point?: VecLike) => Promise<void>>(undefined)

  useEffect(() => {
    const controller = new AbortController()
    async function addLink(url: string, point?: VecLike) {
      const trimmed = url.trim()
      if (!trimmed || trimmed.length > 2048) {
        addToast({ title: '请输入有效的 HTTP 或 HTTPS 链接（最多 2048 字符）。', severity: 'error' })
        return
      }
      if (editor.getIsReadonly() || controller.signal.aborted) return
      const toastId = addToast({ title: '正在解析链接…', severity: 'info', keepOpen: true })
      try {
        await insertLinkCard(editor, trimmed, controller.signal, point)
      } catch (error) {
        if (!controller.signal.aborted) addToast({ title: linkErrorMessage(error), severity: 'error' })
      } finally {
        removeToast(toastId)
      }
    }
    createLink.current = addLink
    editor.registerExternalContentHandler('url', ({ url, point }) => {
      const pastePoint = point ?? (editor.inputs.getShiftKey() ? editor.inputs.getCurrentPagePoint() : undefined)
      return addLink(url, pastePoint)
    })
    return () => {
      createLink.current = undefined
      editor.registerExternalContentHandler('url', null)
      controller.abort()
    }
  }, [addToast, editor, removeToast])

  useEffect(() => registerMindmapEffects(editor), [editor])

  useEffect(() => {
    const container = editor.getContainer()
    function onKeyDown(event: KeyboardEvent) {
      if (event.defaultPrevented || event.isComposing || event.ctrlKey || event.altKey || event.metaKey || event.shiftKey ||
        editor.menus.hasAnyOpenMenus() || editor.getEditingShapeId() || editor.getIsReadonly() || !editor.isIn('select.idle')) return
      if (event.target instanceof Element && event.target.closest('input, textarea, select, button, a, [contenteditable]')) return
      if (container.ownerDocument.activeElement?.closest('[role="dialog"], [role="menu"], [role="menuitem"]')) return
      if (!['Tab', 'Enter'].includes(event.key)) return
      const shape = editor.getOnlySelectedShape()
      if (shape?.type !== EDGELESS_MINDMAP_SHAPE_TYPE || shape.isLocked || editor.isShapeHidden(shape)) return
      event.preventDefault()
      event.stopPropagation()
      if (event.repeat) return
      addMindmapNode(editor, shape, event.key === 'Enter')
    }
    container.addEventListener('keydown', onKeyDown, true)
    return () => container.removeEventListener('keydown', onKeyDown, true)
  }, [editor])

  function insertCard(type: typeof EDGELESS_MARKDOWN_SHAPE_TYPE | typeof EDGELESS_TABLE_SHAPE_TYPE, size: { w: number; h: number }) {
    const point = editor.getViewportPageBounds().center
    const id = createShapeId()
    editor.setCurrentTool('select.idle')
    editor.markHistoryStoppingPoint('insert canvas card')
    editor.createShape({ id, type, parentId: editor.getCurrentPageId(),
      x: point.x - size.w / 2, y: point.y - size.h / 2 }).select(id)
    focusCanvas(editor)
  }

  async function download(format: CanvasExportFormat) {
    setExporting(true)
    try {
      if (!await exportCanvas(editor, title, format)) addToast({ title: '画布还是空的，添加内容后即可导出。', severity: 'info' })
    } catch {
      addToast({ title: '导出失败，请稍后重试。', severity: 'error' })
    } finally {
      setExporting(false)
    }
  }

  if (!target) return null
  return createPortal(<>
    <button type="button" className="button" disabled={readonly} onClick={() => {
      insertMindmap(editor)
      focusCanvas(editor)
    }}><GitFork size={15} aria-hidden="true" />思维导图</button>
    <button type="button" className="button" disabled={readonly || !selected} onClick={() => {
      if (!selected) return
      editor.markHistoryStoppingPoint('organize mindmap')
      editor.run(() => organizeMindmap(editor, selected.props.treeId))
      focusCanvas(editor)
    }}>整理导图</button>
    <button type="button" className="button" disabled={readonly}
      onClick={() => insertCard(EDGELESS_MARKDOWN_SHAPE_TYPE, markdownSize)}>Markdown</button>
    <button type="button" className="button" disabled={readonly}
      onClick={() => insertCard(EDGELESS_TABLE_SHAPE_TYPE, tableSize)}><Table2 size={15} aria-hidden="true" />表格</button>
    <button type="button" className="button" disabled={readonly} ref={linkTrigger} onClick={() => setLinkUrl('')}>
      <Link2 size={15} aria-hidden="true" />链接卡片
    </button>
    <details className="canvas-export-menu" onBlur={event => {
      if (!event.currentTarget.contains(event.relatedTarget)) event.currentTarget.open = false
    }} onKeyDown={event => {
      if (event.key === 'Escape') {
        event.currentTarget.open = false
        event.currentTarget.querySelector('summary')?.focus()
      }
    }}>
      <summary className="button"><Download size={15} aria-hidden="true" />{exporting ? '正在导出…' : '导出'}</summary>
      <div className="canvas-export-options">
        {exportFormats.map(format => <button key={format} type="button" className="button" disabled={exporting}
          onClick={event => {
            const menu = event.currentTarget.closest('details')
            if (menu) menu.open = false
            menu?.querySelector('summary')?.focus()
            void download(format)
          }}>导出 {format.toUpperCase()}</button>)}
      </div>
    </details>
    {linkUrl !== null && <WorkspaceDialog title="添加链接卡片" returnFocus={linkTrigger.current} close={() => setLinkUrl(null)}>
      <form className="canvas-link-dialog" onSubmit={event => {
        event.preventDefault()
        setLinkUrl(null)
        void createLink.current?.(linkUrl)
      }}>
        <label>链接地址<input autoFocus required type="text" inputMode="url" maxLength={2048}
          value={linkUrl} onChange={event => setLinkUrl(event.target.value)} placeholder="https://…" /></label>
        <div className="dialog-actions">
          <button type="button" className="button" onClick={() => setLinkUrl(null)}>取消</button>
          <button type="submit" className="button primary" disabled={!linkUrl.trim()}>添加</button>
        </div>
      </form>
    </WorkspaceDialog>}
  </>, target)
}
