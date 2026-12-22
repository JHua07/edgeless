import type { DropWithAsset } from '@edgeless/shared'
import { useEffect, useRef, useState } from 'react'
import { formatBytes } from '../../lib/files'
import { isAndroidNativeBridgeAvailable, subscribeAndroid } from '../../lib/android-native'
import { WorkspaceDialog } from '../notebooks/workspace-dialog'
import {
  clearPendingShareMarker, discardShare, hasPendingShare, ingestNativeAndroidShares, isShareItemPending, loadPendingShares, removeShareItem, sendShareItem,
} from './share-target'
import type { PendingShare, ShareItem } from './share-target'

export function ShareTargetInbox({ onDropSent }: { onDropSent: (drop: DropWithAsset) => void }) {
  const [shares, setShares] = useState<PendingShare[]>([])
  const [open, setOpen] = useState(false)
  const [loadingError, setLoadingError] = useState(false)
  const [attempt, setAttempt] = useState(0)
  const [busy, setBusy] = useState(false)
  const [sent, setSent] = useState(0)
  const [errors, setErrors] = useState<Record<string, string>>({})
  const sending = useRef<AbortController | null>(null)

  useEffect(() => () => sending.current?.abort(), [])

  useEffect(() => subscribeAndroid(event => {
    if (event.event === 'share-ready') setAttempt(value => value + 1)
  }), [])

  useEffect(() => {
    const hasNativeBridge = isAndroidNativeBridgeAvailable()
    if (!('indexedDB' in window) && !hasPendingShare() && !hasNativeBridge) return
    let active = true
    void ingestNativeAndroidShares().then(() => false, () => true)
      .then(async nativeError => ({ pending: await loadPendingShares(), nativeError }))
      .then(({ pending, nativeError }) => {
        if (!active) return
        setShares(pending)
        setOpen(pending.length > 0 || hasPendingShare())
        setLoadingError(nativeError)
      }, () => { if (active) setLoadingError(true) })
    return () => { active = false }
  }, [attempt])

  useEffect(() => {
    if (open) clearPendingShareMarker()
  }, [open])

  function removeFromView(share: PendingShare, item?: ShareItem) {
    setShares(current => current.flatMap(record => {
      if (record.id !== share.id) return [record]
      if (!item) return []
      const items = record.items.filter(candidate => candidate.clientId !== item.clientId)
      return items.length ? [{ ...record, items }] : []
    }))
  }

  async function send(share: PendingShare, items: ShareItem[]) {
    if (sending.current) return
    const controller = new AbortController()
    sending.current = controller
    const { signal } = controller
    setBusy(true)
    setErrors(current => ({ ...current, [share.id]: '' }))
    try {
      for (const item of items) {
        if (signal.aborted) break
        try {
          if (!await isShareItemPending(share, item.clientId)) {
            removeFromView(share, item)
            continue
          }
          const drop = await sendShareItem(item, signal)
          await removeShareItem(share, item.clientId)
          if (signal.aborted) break
          removeFromView(share, item)
          setSent(count => count + 1)
          onDropSent(drop)
        } catch {
          if (signal.aborted) break
          setErrors(current => ({ ...current, [item.clientId]: '未能确认发送完成。请重试或丢弃此项。' }))
        }
      }
    } finally {
      sending.current = null
      if (!signal.aborted) setBusy(false)
    }
  }

  async function discard(share: PendingShare, item?: ShareItem) {
    setBusy(true)
    try {
      if (item) await removeShareItem(share, item.clientId)
      else await discardShare(share)
      removeFromView(share, item)
      setErrors(current => ({ ...current, [share.id]: '' }))
    } catch {
      setErrors(current => ({ ...current, [share.id]: '无法丢弃分享内容，请重试。' }))
    } finally {
      setBusy(false)
    }
  }

  const loadFailure = loadingError && <div role="alert">
    无法读取此设备上的分享内容。
    <button type="button" className="button" onClick={() => setAttempt(value => value + 1)}>重试</button>
  </div>
  if (!open && loadingError) return <div className="share-status">{loadFailure}</div>

  if (!open) return shares.length > 0 ? <div className="share-status">
    <button type="button" className="button" onClick={() => setOpen(true)}>处理待导入的分享</button>
  </div> : null

  return <WorkspaceDialog title="确认导入分享内容到中转站" close={() => setOpen(false)} busy={busy}>
    {loadFailure}
    <div className="share-review">
      {!shares.length && <p role="status">{sent ? `已发送 ${sent} 项到中转站。` : '没有待导入的分享内容。'}</p>}
      {shares.map(share => <section className="share-review-entry" key={share.id}>
        <ul className="share-review-items">
          {share.items.map(item => <li key={item.clientId}>
            {item.kind === 'text' ? <div className="share-review-text">{item.text}</div>
              : <div>{item.file.name} <span className="muted">（{formatBytes(item.file.size)}）</span></div>}
            {errors[item.clientId] && <div className="inline-status">
              <p className="action-error" role="alert">{errors[item.clientId]}</p>
              <button type="button" className="button" disabled={busy} onClick={() => void send(share, [item])}>重试</button>
              <button type="button" className="button" disabled={busy} onClick={() => void discard(share, item)}>丢弃</button>
            </div>}
          </li>)}
        </ul>
        {share.rejectedFiles.length > 0 && <p className="action-error" role="alert">
          以下文件超过 20 MiB，无法导入：{share.rejectedFiles.join('、')}
        </p>}
        {share.skippedFiles > 0 && <p className="action-error" role="alert">
          受每次最多 10 个文件和 50 MiB 的限制，{share.skippedFiles} 个文件未接收。
        </p>}
        {errors[share.id] && <p className="action-error" role="alert">{errors[share.id]}</p>}
        <div className="dialog-actions">
          <button type="button" className="button" disabled={busy} onClick={() => void discard(share)}>丢弃</button>
          {share.items.length > 0 && <button type="button" className="button primary" disabled={busy}
            onClick={() => void send(share, share.items)}>确认发送</button>}
        </div>
      </section>)}
      {busy && <p role="status">正在处理分享内容…</p>}
    </div>
    <div className="dialog-actions">
      <button type="button" className="button" disabled={busy} onClick={() => setOpen(false)}>{shares.length ? '稍后处理' : '关闭'}</button>
    </div>
  </WorkspaceDialog>
}
