import { Map } from 'lucide-react'
import { useId, useLayoutEffect, useRef, useState } from 'react'
import type { ComponentType } from 'react'
import { PANEL_LAYOUT_EVENT } from './floating-panel-collision'

export type CanvasSyncStatus = 'synced' | 'offline' | 'waiting' | 'saving'

export const syncMessages = {
  synced: '已连接 · 实时同步',
  saving: '正在同步更改…',
  waiting: '连接中…',
  offline: '已断开，未同步更改可能会丢失',
} satisfies Record<CanvasSyncStatus, string>

export const syncLabels = { synced: '已同步', waiting: '同步中…', saving: '同步中…', offline: '已断开' }
const minimapKey = 'edgeless:canvas:minimap'

export function CanvasBottomLeftDock({ syncStatus, Minimap, showSyncStatus = true }: {
  syncStatus: CanvasSyncStatus
  Minimap?: ComponentType | null
  showSyncStatus?: boolean
}) {
  const [minimapOpen, setMinimapOpen] = useState(() => {
    try { return globalThis.localStorage?.getItem(minimapKey) === 'true' } catch { return false }
  })
  const minimapId = useId()
  const dock = useRef<HTMLDivElement>(null)
  useLayoutEffect(() => {
    const pane = dock.current?.closest('.editor-pane')
    const notify = () => pane?.dispatchEvent(new Event(PANEL_LAYOUT_EVENT))
    notify()
    return () => { notify() }
  }, [minimapOpen, showSyncStatus, Minimap])
  const syncMessage = syncMessages[syncStatus]
  const minimapLabel = minimapOpen ? '隐藏鹰眼' : '显示鹰眼'

  if (!showSyncStatus && !Minimap) return null

  return <div className="canvas-bottom-left-dock" ref={dock}>
    {minimapOpen && Minimap && <div className="canvas-minimap-card" id={minimapId}><Minimap /></div>}
    <div className="canvas-bottom-left-status" data-compact={!showSyncStatus ? 'true' : undefined}
      role="group" aria-label={showSyncStatus ? '画布状态与导航' : '画布鹰眼导航'}>
      {showSyncStatus && <span className="sync-status" data-status={syncStatus}
        role="status" aria-label={syncMessage} title={syncMessage}>{syncLabels[syncStatus]}</span>}
      {Minimap && <button type="button" className="canvas-minimap-toggle" aria-label={minimapLabel} title={minimapLabel}
        aria-pressed={minimapOpen} aria-controls={minimapOpen ? minimapId : undefined} onClick={() => {
          const next = !minimapOpen
          setMinimapOpen(next)
          try { globalThis.localStorage?.setItem(minimapKey, String(next)) } catch { /* Optional preference. */ }
        }}><Map size={15} aria-hidden="true" /></button>}
    </div>
  </div>
}
