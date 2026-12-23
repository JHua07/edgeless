import { EDGELESS_MARKDOWN_SHAPE_TYPE, EDGELESS_MINDMAP_SHAPE_TYPE, EDGELESS_TABLE_SHAPE_TYPE } from '@edgeless/shared'
import { GitFork, Link2, ListTree, Table2 } from 'lucide-react'
import { useEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { createShapeId, useEditor, useToasts, useValue } from 'tldraw'
import type { VecLike } from 'tldraw'
import { WorkspaceDialog } from '../notebooks/workspace-dialog'
import { CanvasCommandButton, MarkdownIcon } from './canvas-command-button'
import { insertLinkCard, linkErrorMessage } from './shapes/link-card/link-actions'
import { markdownSize } from './shapes/markdown/markdown-shape'
import { addMindmapNode, insertMindmap, organizeMindmap, registerMindmapEffects } from './shapes/mindmap/mindmap-actions'
import { focusCanvas } from './shapes/shape-content'
import { tableSize } from './shapes/table/table-shape'

export function CanvasCommands({ target, mobile }: { target: HTMLElement | null, mobile: boolean }) {
  const editor = useEditor()
  const { addToast, removeToast } = useToasts()
  const selected = useValue('selected mindmap node', () => {
    const shape = editor.getOnlySelectedShape()
    return shape?.type === EDGELESS_MINDMAP_SHAPE_TYPE ? shape : null
  }, [editor])
  const readonly = useValue('canvas readonly', () => editor.getIsReadonly(), [editor])
  const linkTrigger = useRef<HTMLButtonElement>(null)
  const [linkUrl, setLinkUrl] = useState<string | null>(null)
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

  if (!target) return null
  return createPortal(<>
    <CanvasCommandButton mobile={mobile} label="插入思维导图" mobileLabel="思维导图" disabled={readonly}
      icon={<GitFork size={17} aria-hidden="true" />} mobileIcon={<GitFork size={15} aria-hidden="true" />} onClick={() => {
      insertMindmap(editor)
      focusCanvas(editor)
    }} />
    <CanvasCommandButton mobile={mobile} label="自动整理导图" mobileLabel="整理导图" disabled={readonly || !selected}
      icon={<ListTree size={17} aria-hidden="true" />} mobileIcon={false} onClick={() => {
      if (!selected) return
      editor.markHistoryStoppingPoint('organize mindmap')
      editor.run(() => organizeMindmap(editor, selected.props.treeId))
      focusCanvas(editor)
    }} />
    <CanvasCommandButton mobile={mobile} label="插入 Markdown 卡片" mobileLabel="Markdown" disabled={readonly}
      icon={<MarkdownIcon />} mobileIcon={false} onClick={() => insertCard(EDGELESS_MARKDOWN_SHAPE_TYPE, markdownSize)} />
    <CanvasCommandButton mobile={mobile} label="插入表格" mobileLabel="表格" disabled={readonly}
      icon={<Table2 size={17} aria-hidden="true" />} mobileIcon={<Table2 size={15} aria-hidden="true" />}
      onClick={() => insertCard(EDGELESS_TABLE_SHAPE_TYPE, tableSize)} />
    <CanvasCommandButton mobile={mobile} label="插入链接卡片" mobileLabel="链接卡片" disabled={readonly}
      icon={<Link2 size={17} aria-hidden="true" />} mobileIcon={<Link2 size={15} aria-hidden="true" />}
      ref={linkTrigger} onClick={() => setLinkUrl('')} />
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
