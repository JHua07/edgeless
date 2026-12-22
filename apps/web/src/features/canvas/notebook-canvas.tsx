import { useSync } from '@tldraw/sync'
import { useQueryClient } from '@tanstack/react-query'
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { Tldraw } from 'tldraw'
import type { TldrawOptions, TLUiOverrides } from 'tldraw'
import 'tldraw/tldraw.css'
import './file-shape.css'
import './canvas-shapes.css'
import { api } from '../../api'
import type { CanvasBackground, Notebook, NotebookViewport } from '@edgeless/shared'
import { notebookKey, notebookListsKey } from '../notebooks/queries'
import { createEdgelessAssetStore, maxAssetSize } from './asset-store'
import { CanvasBackgroundMode, NotebookCanvasBackground } from './canvas-background'
import { CanvasTransfer } from './canvas-transfer'
import { CanvasCommands } from './canvas-commands'
import { CanvasViewportSync } from './canvas-viewport'
import type { CanvasTransferProps } from './canvas-transfer'
import { shapeUtils, syncedShapeUtils } from './shape-utils'
import { mindmapShapeVisibility } from './shapes/mindmap/mindmap-actions'
import { isPdfFile } from './shapes/pdf/pdf-range'

const assets = createEdgelessAssetStore()
const components = { Background: NotebookCanvasBackground, Grid: null }
const overrides: TLUiOverrides = {
  translations: { 'zh-cn': { 'action.toggle-grid': '切换网格吸附', 'action.toggle-grid.menu': '网格吸附' } },
}
const options: Partial<TldrawOptions> = {
  onClipboardPasteRaw(info) {
    if (info.source !== 'native-event') return
    const { editor, clipboardData, point } = info
    const files = Array.from(clipboardData?.files ?? [])
    if (!files.some(isPdfFile)) return
    void editor.putExternalContent({ type: 'files', files, point })
    return false
  },
}

type CanvasProps = CanvasTransferProps & {
  notebookId: string
  restoreGeneration: number
  initialViewport: NotebookViewport | null
  canvasBackground: CanvasBackground
  statusTarget: HTMLElement | null
  commandTarget: HTMLElement | null
  title: string
  onUnsyncedRiskChange: (hasRisk: boolean) => void
  onSyncedChange: (synced: boolean) => void
}

export default function NotebookCanvas(props: CanvasProps) {
  const [attempt, setAttempt] = useState(0)
  const client = useQueryClient()
  useEffect(() => () => {
    void client.invalidateQueries({ queryKey: notebookListsKey })
  }, [client])

  const needsLicense = import.meta.env.PROD && window.location.protocol === 'https:'
    && !import.meta.env.VITE_TLDRAW_LICENSE_KEY

  return (
    <>
      {needsLicense && <p className="canvas-license-warning" role="status">
        生产环境通过 HTTPS 部署时必须配置 tldraw 许可证，否则画布将在 5 秒后隐藏。
        非商业项目可向 tldraw 申请免费的 Hobby License，将密钥设置为 VITE_TLDRAW_LICENSE_KEY 后重新构建并部署。
      </p>}
      <CanvasSession key={`${props.notebookId}:${props.restoreGeneration}:${attempt}`} {...props}
        retry={() => setAttempt(value => value + 1)} />
    </>
  )
}

function CanvasSession({ notebookId, restoreGeneration, initialViewport, canvasBackground, statusTarget, commandTarget, title,
  onUnsyncedRiskChange, onSyncedChange, retry, ...transfer }: CanvasProps & { retry: () => void }) {
  const client = useQueryClient()
  const connectionCheck = useRef<AbortController>(null)
  useEffect(() => () => connectionCheck.current?.abort(), [])
  const checkGeneration = useCallback(async (signal: AbortSignal) => {
    const notebook = await api.notebook(notebookId, signal)
    signal.throwIfAborted()
    if (notebook.restoreGeneration <= restoreGeneration) return false
    const key = notebookKey(notebookId)
    await client.cancelQueries({ queryKey: key, exact: true })
    signal.throwIfAborted()
    client.setQueryData<Notebook>(key, current =>
      current && current.restoreGeneration >= notebook.restoreGeneration ? current : notebook)
    return true
  }, [client, notebookId, restoreGeneration])

  const getUri = useCallback(async () => {
    connectionCheck.current?.abort()
    const controller = new AbortController()
    connectionCheck.current = controller
    // An offline client may have missed the restore close frame. Check before reconnecting
    // so the old sync client cannot send queued edits into the restored room.
    if (await checkGeneration(controller.signal)) throw new Error('Snapshot restored')
    const uri = new URL(`/ws/notebooks/${encodeURIComponent(notebookId)}`, window.location.href)
    uri.protocol = window.location.protocol === 'https:' ? 'wss:' : 'ws:'
    return uri.href
  }, [checkGeneration, notebookId])
  const store = useSync({ uri: getUri, assets, shapeUtils: syncedShapeUtils })
  const [waitingTooLong, setWaitingTooLong] = useState(false)

  useEffect(() => {
    if (store.status !== 'loading') return
    const timer = window.setTimeout(() => setWaitingTooLong(true), 20_000)
    return () => window.clearTimeout(timer)
  }, [store.status])

  const synced = store.status === 'synced-remote' && store.connectionStatus === 'online'
  const socketError = store.status === 'error'
  const failed = socketError || (store.status === 'loading' && waitingTooLong)
  const hasUnsyncedRisk = failed || (store.status === 'synced-remote' && !synced)
  const message = synced ? '已连接 · 实时同步'
    : hasUnsyncedRisk ? '已断开，未同步更改可能会丢失' : '连接中…'

  useLayoutEffect(() => {
    onSyncedChange(synced)
    return () => onSyncedChange(false)
  }, [synced, onSyncedChange])

  useLayoutEffect(() => {
    if (!hasUnsyncedRisk) return
    onUnsyncedRiskChange(true)
    const warnBeforeUnload = (event: BeforeUnloadEvent) => {
      event.preventDefault()
      event.returnValue = true
    }
    window.addEventListener('beforeunload', warnBeforeUnload)
    return () => {
      window.removeEventListener('beforeunload', warnBeforeUnload)
      onUnsyncedRiskChange(false)
    }
  }, [hasUnsyncedRisk, onUnsyncedRiskChange])

  useEffect(() => {
    if (synced) return
    const controller = new AbortController()
    const timer = window.setTimeout(checkSession, socketError ? 0 : 3_000)
    function checkSession() {
      window.clearTimeout(timer)
      // api.me dispatches 401s through the centralized unauthorized handler.
      void api.me(controller.signal).catch(() => {})
      if (socketError) void checkGeneration(controller.signal).catch(() => {})
    }
    window.addEventListener('online', checkSession)
    return () => {
      window.clearTimeout(timer)
      window.removeEventListener('online', checkSession)
      controller.abort()
    }
  }, [synced, socketError, checkGeneration])

  return (
    <>
      {statusTarget && createPortal(
        <span className="sync-status" data-status={synced ? 'synced' : hasUnsyncedRisk ? 'offline' : 'waiting'} role="status">
          {message}
        </span>, statusTarget,
      )}
      {store.status === 'synced-remote' ? (
        <div className="canvas-container">
          <CanvasBackgroundMode.Provider value={canvasBackground}>
            <Tldraw store={store} shapeUtils={shapeUtils} getShapeVisibility={mindmapShapeVisibility} licenseKey={import.meta.env.VITE_TLDRAW_LICENSE_KEY || undefined}
              locale="zh-cn" maxAssetSize={maxAssetSize} options={options} components={components} overrides={overrides}>
              <CanvasViewportSync notebookId={notebookId} restoreGeneration={restoreGeneration} initialViewport={initialViewport} />
              <CanvasTransfer {...transfer} commandTarget={commandTarget} />
              <CanvasCommands target={commandTarget} title={title} />
            </Tldraw>
          </CanvasBackgroundMode.Provider>
        </div>
      ) : (
        <div className="canvas-message">
          {failed ? (
            <>
              <p role="alert">无法连接画布。请检查网络后重试。</p>
              <button className="button" onClick={retry}>重试连接</button>
            </>
          ) : <p role="status">正在同步画布…</p>}
        </div>
      )}
    </>
  )
}
