import { useSync } from '@tldraw/sync'
import type { UseSyncConnectFn } from '@tldraw/sync'
import { useQueryClient } from '@tanstack/react-query'
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react'
import { Tldraw, useEditor } from 'tldraw'
import type { ChangeSource, HistoryEntry, TLComponents, TLRecord, TldrawOptions, TLUiOverrides } from 'tldraw'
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
import { exportCanvas } from './canvas-export'
import type { CanvasExport } from './canvas-export'
import { CanvasInteractionMode, ReadonlyPageMenu } from './canvas-interaction-mode'
import { CanvasViewportSync } from './canvas-viewport'
import { CanvasSyncActivity, CanvasSyncSocket } from './canvas-sync-activity'
import type { CanvasTransferProps } from './canvas-transfer'
import { CompactDesktopStylePanel, DraggableCanvasToolbar, DraggableStylePanel } from './draggable-canvas-chrome'
import {
  CanvasActions, CanvasBottomLeftNavigation, CanvasHistory, CanvasNavigationContext, CanvasPages, CanvasZoom,
} from './canvas-navigation'
import { CanvasBottomLeftDock } from './canvas-bottom-left-dock'
import type { CanvasSyncStatus } from './canvas-bottom-left-dock'
import { shapeUtils, syncedShapeUtils } from './shape-utils'
import { mindmapShapeVisibility } from './shapes/mindmap/mindmap-actions'

const assets = createEdgelessAssetStore()
const editComponents = {
  Background: NotebookCanvasBackground, Grid: null, Toolbar: DraggableCanvasToolbar, StylePanel: DraggableStylePanel,
  NavigationPanel: CanvasBottomLeftNavigation, TopPanel: CompactDesktopStylePanel,
} satisfies TLComponents
const readComponents = {
  ...editComponents,
  Toolbar: null,
  MainMenu: null,
  QuickActions: null,
  ActionsMenu: null,
  StylePanel: null,
  TopPanel: null,
  HelperButtons: null,
  ContextMenu: null,
  PageMenu: ReadonlyPageMenu,
} satisfies TLComponents
const desktopMenu = {
  MenuPanel: null, MainMenu: null, PageMenu: null, QuickActions: null, ActionsMenu: null, StylePanel: null, TopPanel: null,
} satisfies TLComponents
const desktopEditComponents = { ...editComponents, ...desktopMenu }
const desktopReadComponents = { ...readComponents, ...desktopMenu }
const overrides: TLUiOverrides = {
  translations: { 'zh-cn': { 'action.toggle-grid': '切换网格吸附', 'action.toggle-grid.menu': '网格吸附' } },
  tools: (_, tools) => {
    const select = tools.select
    return select ? { ...tools, select: { ...select, readonlyOk: false } } : tools
  },
  actions: (_, actions) => {
    const selectAll = actions['select-all']
    return selectAll ? { ...actions, 'select-all': { ...selectAll, readonlyOk: false } } : actions
  },
}
const options: Partial<TldrawOptions> = {
  onClipboardPasteRaw(info) {
    if (info.source !== 'native-event') return
    const { editor, clipboardData, point } = info
    const files = Array.from(clipboardData?.files ?? [])
    if (!files.some(file => !file.type.startsWith('image/'))) return
    if (!editor.getIsReadonly()) void editor.putExternalContent({ type: 'files', files, point })
    return false
  },
}

const desktopOptions: Partial<TldrawOptions> = { ...options, actionShortcutsLocation: 'menu' }

type CanvasProps = CanvasTransferProps & {
  notebookId: string
  restoreGeneration: number
  initialViewport: NotebookViewport | null
  initialViewportSeq: number
  canvasBackground: CanvasBackground
  readOnly: boolean
  commandTarget: HTMLElement | null
  pdfTarget: HTMLElement | null
  zoomTarget: HTMLElement | null
  pagesTarget: HTMLElement | null
  historyTarget: HTMLElement | null
  actionsTarget: HTMLElement | null
  mobile: boolean
  showBottomLeftSync?: boolean
  title: string
  onUnsyncedRiskChange: (hasRisk: boolean) => void
  onSyncStatusChange: (status: CanvasSyncStatus) => void
  onExportReady: (exportAction: CanvasExport | null) => void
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

function CanvasSession({ notebookId, restoreGeneration, initialViewport, initialViewportSeq, canvasBackground, readOnly, commandTarget, pdfTarget, zoomTarget, mobile, showBottomLeftSync = true, title,
  pagesTarget, historyTarget, actionsTarget,
  onUnsyncedRiskChange, onSyncStatusChange, onExportReady, retry, ...transfer }: CanvasProps & { retry: () => void }) {
  const client = useQueryClient()
  const [pending, setPending] = useState(false)
  const activity = useRef<CanvasSyncActivity>(null)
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
    uri.searchParams.set('generation', String(restoreGeneration))
    return uri
  }, [checkGeneration, notebookId, restoreGeneration])
  const connect = useCallback<UseSyncConnectFn>(({ sessionId, storeId }) => {
    const tracker = new CanvasSyncActivity(hasPending => {
      onUnsyncedRiskChange(hasPending)
      setPending(hasPending)
    })
    activity.current = tracker
    return new CanvasSyncSocket(async () => {
      const uri = await getUri()
      uri.searchParams.set('sessionId', sessionId)
      uri.searchParams.set('storeId', storeId)
      return uri.href
    }, tracker)
  }, [getUri, onUnsyncedRiskChange])
  const store = useSync({ connect, assets, shapeUtils: syncedShapeUtils })
  const liveStore = store.status === 'synced-remote' ? store.store : undefined
  useLayoutEffect(() => {
    if (!liveStore) return
    const unlisten = liveStore.listen(({ changes }) => activity.current?.record(changes),
      { scope: 'document', source: 'user' })
    // This synchronous tldraw 5.7 hook also covers navigation before the batched store listener fires.
    const storeWithHistory = liveStore as typeof liveStore & {
      addHistoryInterceptor: (fn: (entry: HistoryEntry<TLRecord>, source: ChangeSource) => void) => () => void
    }
    const unwatch = storeWithHistory.addHistoryInterceptor(({ changes }, source) => {
      if (source !== 'user') return
      const document = liveStore.filterChangesByScope(changes, 'document')
      if (document) activity.current?.markLocalEdit(document)
    })
    return () => { unlisten(); unwatch() }
  }, [liveStore])
  const [waitingTooLong, setWaitingTooLong] = useState(false)

  useEffect(() => {
    if (store.status !== 'loading') return
    const timer = window.setTimeout(() => setWaitingTooLong(true), 20_000)
    return () => window.clearTimeout(timer)
  }, [store.status])

  const synced = store.status === 'synced-remote' && store.connectionStatus === 'online'
  const socketError = store.status === 'error'
  const failed = socketError || (store.status === 'loading' && waitingTooLong)
  const offline = failed || (store.status === 'synced-remote' && !synced)
  const hasUnsyncedRisk = offline || pending
  const syncStatus = synced ? pending ? 'saving' : 'synced' : offline ? 'offline' : 'waiting'
  const editUi = mobile ? editComponents : desktopEditComponents
  const readUi = mobile ? readComponents : desktopReadComponents

  useLayoutEffect(() => {
    onSyncStatusChange(syncStatus)
    return () => onSyncStatusChange('waiting')
  }, [syncStatus, onSyncStatusChange])

  useLayoutEffect(() => () => onUnsyncedRiskChange(false), [onUnsyncedRiskChange])
  useLayoutEffect(() => {
    onUnsyncedRiskChange(hasUnsyncedRisk)
    if (!hasUnsyncedRisk) return
    const warnBeforeUnload = (event: BeforeUnloadEvent) => {
      event.preventDefault()
      event.returnValue = true
    }
    window.addEventListener('beforeunload', warnBeforeUnload)
    return () => {
      window.removeEventListener('beforeunload', warnBeforeUnload)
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
      {store.status === 'synced-remote' ? (
        <div className="canvas-container">
          <CanvasNavigationContext.Provider value={{ mobile, readOnly, syncStatus, showSyncStatus: showBottomLeftSync }}>
            <CanvasBackgroundMode.Provider value={canvasBackground}>
              <Tldraw store={store} shapeUtils={shapeUtils} getShapeVisibility={mindmapShapeVisibility} licenseKey={import.meta.env.VITE_TLDRAW_LICENSE_KEY || undefined}
                locale="zh-cn" maxAssetSize={maxAssetSize} options={mobile ? options : desktopOptions} components={readOnly ? readUi : editUi} overrides={overrides}>
                <CanvasInteractionMode readOnly={readOnly} />
                <CanvasViewportSync notebookId={notebookId} restoreGeneration={restoreGeneration}
                  initialViewport={initialViewport} initialViewportSeq={initialViewportSeq} />
                <CanvasTransfer {...transfer} pdfTarget={pdfTarget} mobile={mobile} />
                <CanvasCommands target={commandTarget} mobile={mobile} />
                {!mobile && zoomTarget && <CanvasZoom target={zoomTarget} />}
                {!mobile && pagesTarget && <CanvasPages target={pagesTarget} readOnly={readOnly} />}
                {!mobile && !readOnly && historyTarget && <CanvasHistory target={historyTarget} />}
                {!mobile && !readOnly && actionsTarget && <CanvasActions target={actionsTarget} />}
                <CanvasExportBridge title={title} onExportReady={onExportReady} />
              </Tldraw>
            </CanvasBackgroundMode.Provider>
          </CanvasNavigationContext.Provider>
        </div>
      ) : (
        <>
          <div className="canvas-message">
            {failed ? (
              <>
                <p role="alert">无法连接画布。请检查网络后重试。</p>
                <button className="button" onClick={retry}>重试连接</button>
              </>
          ) : <p role="status">正在同步画布…</p>}
        </div>
        {!mobile && <CanvasBottomLeftDock syncStatus={syncStatus} showSyncStatus={showBottomLeftSync} />}
        </>
      )}
    </>
  )
}

function CanvasExportBridge({ title, onExportReady }: { title: string, onExportReady: CanvasProps['onExportReady'] }) {
  const editor = useEditor()
  useLayoutEffect(() => {
    onExportReady(format => exportCanvas(editor, title, format))
    return () => onExportReady(null)
  }, [editor, onExportReady, title])
  return null
}
