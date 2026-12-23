import { Check, Copy, EllipsisVertical, Files, Magnet, Pencil, Plus, Redo2, SquareCheck, Trash2, Undo2 } from 'lucide-react'
import { createContext, useContext, useState } from 'react'
import { createPortal } from 'react-dom'
import { DefaultNavigationPanel, PageRecordType, useEditor, useTldrawUiComponents, useValue } from 'tldraw'
import type { TLPage, TLPageId } from 'tldraw'
import { CapsuleButton, CapsulePopover } from '../notebooks/editor-capsule'
import { CanvasBottomLeftDock } from './canvas-bottom-left-dock'
import type { CanvasSyncStatus } from './canvas-bottom-left-dock'

export const CanvasNavigationContext = createContext<{
  mobile: boolean, readOnly: boolean, syncStatus: CanvasSyncStatus, showSyncStatus?: boolean
}>({
  mobile: false, readOnly: false, syncStatus: 'waiting', showSyncStatus: true,
})

export function CanvasBottomLeftNavigation() {
  const { mobile, readOnly, syncStatus, showSyncStatus = true } = useContext(CanvasNavigationContext)
  const { Minimap } = useTldrawUiComponents()
  if (mobile) return readOnly ? null : <DefaultNavigationPanel />
  return <CanvasBottomLeftDock syncStatus={syncStatus} Minimap={Minimap} showSyncStatus={showSyncStatus} />
}

export function CanvasZoom({ target }: { target: HTMLElement }) {
  const editor = useEditor()
  const zoom = useValue('capsule zoom percent', () => Math.round(editor.getZoomLevel() * 100), [editor])
  return createPortal(<CapsulePopover label="缩放视图 (点击调整)" className="capsule-zoom-options"
    buttonClassName="capsule-zoom-button" icon={`${zoom}%`}>
    {close => ([
      ['放大 (+)', () => editor.zoomIn()],
      ['缩小 (−)', () => editor.zoomOut()],
      ['重置 100%', () => editor.resetZoom()],
      ['适配全部内容', () => editor.zoomToFit()],
    ] as const).map(([label, action]) => <button key={label} type="button" className="button" onClick={() => {
      action()
      close()
    }}>{label}</button>)}
  </CapsulePopover>, target)
}

export function CanvasPages({ target, readOnly }: { target: HTMLElement, readOnly: boolean }) {
  const editor = useEditor()
  const pages = useValue('capsule pages', () => editor.getPages(), [editor])
  const current = useValue('capsule current page', () => editor.getCurrentPageId(), [editor])
  const name = pages.find(page => page.id === current)?.name
  return createPortal(<CapsulePopover key={String(readOnly)} label={name ? `页面：${name}` : '页面'}
    className="canvas-popover capsule-page-options" icon={<Files size={17} aria-hidden="true" />}>
    {close => <CanvasPageList pages={pages} current={current} readOnly={readOnly} close={close} />}
  </CapsulePopover>, target)
}

function CanvasPageList({ pages, current, readOnly, close }: {
  pages: TLPage[], current: TLPageId, readOnly: boolean, close: () => void
}) {
  const editor = useEditor()
  const [rename, setRename] = useState<{ id: TLPageId, name: string } | null>(null)

  return <>
    {pages.map(page => <div className="capsule-page-row" key={page.id}>
      {rename?.id === page.id ? <form className="capsule-page-rename" onSubmit={event => {
        event.preventDefault()
        const name = rename.name.trim()
        if (!name) return
        if (name !== page.name) {
          editor.markHistoryStoppingPoint('rename page')
          editor.updatePage({ id: page.id, name })
        }
        close()
      }}>
        <input aria-label="页面名称" autoFocus value={rename.name} onChange={event => setRename({ id: page.id, name: event.target.value })} />
        <button type="submit" className="button capsule-page-icon" aria-label="保存页面名称" disabled={!rename.name.trim()}>
          <Check size={15} aria-hidden="true" />
        </button>
      </form> : <>
        <button type="button" className="button capsule-page-select" aria-current={page.id === current ? 'page' : undefined}
          title={page.name} onClick={() => {
            if (page.id !== current) editor.setCurrentPage(page.id)
            close()
          }}>
          <span>{page.name}</span>{page.id === current && <Check size={15} aria-hidden="true" />}
        </button>
        {!readOnly && <>
          <button type="button" className="button capsule-page-icon" title="重命名页面" aria-label={`重命名页面：${page.name}`}
            onClick={() => setRename({ id: page.id, name: page.name })}><Pencil size={14} aria-hidden="true" /></button>
          <button type="button" className="button capsule-page-icon danger" title="删除页面" aria-label={`删除页面：${page.name}`}
            disabled={pages.length <= 1} onClick={() => {
              if (editor.getPages().length <= 1) return
              editor.markHistoryStoppingPoint('delete page')
              editor.deletePage(page.id)
              close()
            }}><Trash2 size={14} aria-hidden="true" /></button>
        </>}
      </>}
    </div>)}
    {!readOnly && <button type="button" className="button capsule-page-create" disabled={pages.length >= editor.options.maxPages}
      onClick={() => {
        const count = editor.getPages().length
        if (count >= editor.options.maxPages) return
        const id = PageRecordType.createId()
        editor.markHistoryStoppingPoint('create page')
        editor.createPage({ name: `Page ${count + 1}`, id })
        editor.setCurrentPage(id)
        close()
      }}><Plus size={16} aria-hidden="true" />新建页面</button>}
  </>
}

export function CanvasHistory({ target }: { target: HTMLElement }) {
  const editor = useEditor()
  const canUndo = useValue('capsule can undo', () => editor.getCanUndo(), [editor])
  const canRedo = useValue('capsule can redo', () => editor.getCanRedo(), [editor])
  const mac = /Mac/i.test(globalThis.navigator?.platform ?? '')
  return createPortal(<>
    <CapsuleButton label={mac ? '撤销 (⌘Z)' : '撤销 (Ctrl+Z)'} aria-keyshortcuts={mac ? 'Meta+Z' : 'Control+Z'}
      disabled={!canUndo} onClick={() => editor.undo()}><Undo2 size={17} aria-hidden="true" /></CapsuleButton>
    <CapsuleButton label={mac ? '重做 (⌘⇧Z)' : '重做 (Ctrl+Shift+Z)'} aria-keyshortcuts={mac ? 'Meta+Shift+Z' : 'Control+Shift+Z'}
      disabled={!canRedo} onClick={() => editor.redo()}><Redo2 size={17} aria-hidden="true" /></CapsuleButton>
  </>, target)
}

export function CanvasActions({ target }: { target: HTMLElement }) {
  const editor = useEditor()
  const hasSelection = useValue('capsule has selection', () => editor.getSelectedShapeIds().length > 0, [editor])
  const isGridMode = useValue('capsule grid mode', () => editor.getInstanceState().isGridMode, [editor])
  return createPortal(<CapsulePopover label="画布操作（复制 / 删除 / 全选 / 网格吸附）" align="end"
    className="canvas-popover capsule-canvas-actions" icon={<EllipsisVertical size={17} aria-hidden="true" />}>
    {close => <>
      <button type="button" className="button" disabled={!hasSelection} onClick={() => {
        editor.markHistoryStoppingPoint('duplicate shapes')
        editor.duplicateShapes(editor.getSelectedShapeIds())
        close()
      }}><Copy size={16} aria-hidden="true" />复制副本</button>
      <button type="button" className="button danger" disabled={!hasSelection} onClick={() => {
        editor.markHistoryStoppingPoint('delete shapes')
        editor.deleteShapes(editor.getSelectedShapeIds())
        close()
      }}><Trash2 size={16} aria-hidden="true" />删除选中</button>
      <button type="button" className="button" onClick={() => {
        editor.markHistoryStoppingPoint('select all')
        if (!editor.isIn('select')) {
          editor.complete()
          editor.setCurrentTool('select')
        }
        editor.selectAll()
        close()
      }}><SquareCheck size={16} aria-hidden="true" />全选本页</button>
      <button type="button" className="button" aria-pressed={isGridMode} onClick={() => {
        editor.updateInstanceState({ isGridMode: !editor.getInstanceState().isGridMode })
        close()
      }}><Magnet size={16} aria-hidden="true" />网格吸附</button>
    </>}
  </CapsulePopover>, target)
}
