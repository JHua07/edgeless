import { createContext, useContext } from 'react'
import { createPortal } from 'react-dom'
import { DefaultNavigationPanel, useEditor, useTldrawUiComponents, useValue } from 'tldraw'
import { CapsulePopover } from '../notebooks/editor-capsule'
import { CanvasBottomLeftDock } from './canvas-bottom-left-dock'
import type { CanvasSyncStatus } from './canvas-bottom-left-dock'

export const CanvasNavigationContext = createContext<{ mobile: boolean, readOnly: boolean, syncStatus: CanvasSyncStatus }>({
  mobile: false, readOnly: false, syncStatus: 'waiting',
})

export function CanvasBottomLeftNavigation() {
  const { mobile, readOnly, syncStatus } = useContext(CanvasNavigationContext)
  const { Minimap } = useTldrawUiComponents()
  if (mobile) return readOnly ? null : <DefaultNavigationPanel />
  return <CanvasBottomLeftDock syncStatus={syncStatus} Minimap={Minimap} />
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
