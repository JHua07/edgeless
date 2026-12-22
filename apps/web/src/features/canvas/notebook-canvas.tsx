import { useSync } from '@tldraw/sync'
import { useQueryClient } from '@tanstack/react-query'
import { useEffect, useLayoutEffect, useState } from 'react'
import { createPortal } from 'react-dom'
import { Tldraw } from 'tldraw'
import 'tldraw/tldraw.css'
import './file-shape.css'
import { api } from '../../api'
import { notebookListsKey } from '../notebooks/queries'
import { createEdgelessAssetStore, maxAssetSize } from './asset-store'
import { CanvasTransfer } from './canvas-transfer'
import type { CanvasTransferProps } from './canvas-transfer'
import { shapeUtils, syncedShapeUtils } from './edgeless-file-shape'

const assets = createEdgelessAssetStore()

type CanvasProps = CanvasTransferProps & {
  notebookId: string
  statusTarget: HTMLElement | null
  onUnsyncedRiskChange: (hasRisk: boolean) => void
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
      <CanvasSession key={attempt} {...props} retry={() => setAttempt(value => value + 1)} />
    </>
  )
}

function CanvasSession({ notebookId, statusTarget, onUnsyncedRiskChange, retry, ...transfer }: CanvasProps & { retry: () => void }) {
  const uri = new URL(`/ws/notebooks/${encodeURIComponent(notebookId)}`, window.location.href)
  uri.protocol = window.location.protocol === 'https:' ? 'wss:' : 'ws:'
  const store = useSync({ uri: uri.href, assets, shapeUtils: syncedShapeUtils })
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
    }
    window.addEventListener('online', checkSession)
    return () => {
      window.clearTimeout(timer)
      window.removeEventListener('online', checkSession)
      controller.abort()
    }
  }, [synced, socketError])

  return (
    <>
      {statusTarget && createPortal(
        <span className="sync-status" data-status={synced ? 'synced' : hasUnsyncedRisk ? 'offline' : 'waiting'} role="status">
          {message}
        </span>, statusTarget,
      )}
      {store.status === 'synced-remote' ? (
        <div className="canvas-container">
          <Tldraw store={store} shapeUtils={shapeUtils} licenseKey={import.meta.env.VITE_TLDRAW_LICENSE_KEY || undefined}
            locale="zh-cn" maxAssetSize={maxAssetSize}>
            <CanvasTransfer {...transfer} />
          </Tldraw>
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
