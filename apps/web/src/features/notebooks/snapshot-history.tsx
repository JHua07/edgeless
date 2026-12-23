import type { NotebookSnapshot } from '@edgeless/shared'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { History } from 'lucide-react'
import { useRef, useState } from 'react'
import { api } from '../../api'
import { formatTime } from '../../lib/files'
import { CapsuleButton } from './editor-capsule'
import { notebookKey, useNotebookCache } from './queries'
import { WorkspaceDialog } from './workspace-dialog'

function snapshotReason(reason: string) {
  if (reason === 'auto') return '自动快照'
  if (reason === 'manual') return '手动快照'
  if (reason.startsWith('manual:')) return `手动快照 · ${reason.slice(7)}`
  if (reason === 'pre-restore') return '回滚前自动备份'
  return '快照'
}

export const snapshotRestoreKey = (id: string) => ['notebooks', 'snapshot-restore', id] as const

export function SnapshotHistory({ notebookId, synced }: { notebookId: string, synced: boolean }) {
  const [open, setOpen] = useState(false)
  const trigger = useRef<HTMLButtonElement>(null)
  return <>
    <CapsuleButton label="历史版本与快照" ref={trigger} aria-haspopup="dialog" onClick={() => setOpen(true)}>
      <History size={17} aria-hidden="true" />
    </CapsuleButton>
    {open && <SnapshotHistoryDialog notebookId={notebookId} trigger={trigger.current} close={() => setOpen(false)} synced={synced} />}
  </>
}

export function SnapshotHistoryDialog({ notebookId, trigger, close, synced }: {
  notebookId: string, trigger: HTMLElement | null, close: () => void, synced: boolean
}) {
  const client = useQueryClient()
  const cache = useNotebookCache()
  const [label, setLabel] = useState('')
  const [selected, setSelected] = useState<NotebookSnapshot | null>(null)
  const [message, setMessage] = useState('')
  const queryKey = ['notebooks', 'snapshots', notebookId] as const
  const snapshots = useQuery({ queryKey, queryFn: ({ signal }) => api.snapshots(notebookId, signal) })
  const create = useMutation({
    mutationFn: (name: string) => api.createSnapshot(notebookId, name ? { label: name } : {}),
    onSuccess: async () => {
      setLabel('')
      setMessage('快照已保存。')
      await client.invalidateQueries({ queryKey })
    },
  })
  const restore = useMutation({
    mutationKey: snapshotRestoreKey(notebookId),
    mutationFn: (snapshotId: number) => api.restoreSnapshot(notebookId, snapshotId),
    onSuccess: async ({ notebook, preRestoreSnapshot }) => {
      setSelected(null)
      setMessage(preRestoreSnapshot ? '已回滚，回滚前的画布已备份。' : '已回滚。')
      await cache.save(notebook)
      await Promise.all([
        client.invalidateQueries({ queryKey }),
        client.invalidateQueries({ queryKey: notebookKey(notebookId) }),
      ])
    },
  })
  const busy = create.isPending || restore.isPending

  return <WorkspaceDialog title={selected ? '确认回滚' : '历史版本'} returnFocus={trigger} close={close} busy={busy}
    description={selected ? '当前画布将自动保存为「回滚前自动备份」，随后载入所选版本。' : undefined}>
    {!synced && <p role="status">请等待画布恢复实时同步后再保存或回滚</p>}
    {selected ? <>
      <p>{snapshotReason(selected.reason)} · {formatTime(selected.createdAt)}</p>
      {restore.isError && <p className="action-error" role="alert">回滚失败，请重试。</p>}
      <div className="dialog-actions">
        <button type="button" className="button" autoFocus disabled={busy} onClick={() => setSelected(null)}>取消</button>
        <button type="button" className="button danger" disabled={busy || !synced} onClick={() => restore.mutate(selected.id)}>
          {restore.isPending ? '正在回滚…' : '确认回滚'}
        </button>
      </div>
    </> : <>
      <form className="snapshot-form" onSubmit={event => {
        event.preventDefault()
        if (!synced || busy) return
        setMessage('')
        create.mutate(label.trim())
      }}>
        <label>快照名称（可选）<input maxLength={80} value={label} disabled={busy} onChange={event => setLabel(event.target.value)} /></label>
        <button type="submit" className="button primary" disabled={busy || !synced}>{create.isPending ? '正在保存…' : '保存快照'}</button>
      </form>
      {message && <p className="snapshot-feedback" role="status">{message}</p>}
      {create.isError && <p className="action-error" role="alert">无法保存快照，请重试。</p>}
      {snapshots.isPending && <p role="status">正在读取历史版本…</p>}
      {snapshots.isError && <p className="action-error" role="alert">无法读取历史版本。
        <button type="button" className="button" onClick={() => void snapshots.refetch()}>重试</button>
      </p>}
      {snapshots.isSuccess && (!snapshots.data.length ? <p>暂无快照。</p> : <ul className="snapshot-list">
        {snapshots.data.map(snapshot => <li key={snapshot.id}>
          <div><strong>{snapshotReason(snapshot.reason)}</strong>
            <time dateTime={new Date(snapshot.createdAt).toISOString()}>{formatTime(snapshot.createdAt)}</time></div>
          <button type="button" className="button" disabled={busy || !synced} onClick={() => {
            setMessage('')
            restore.reset()
            setSelected(snapshot)
          }}>回滚到此版本</button>
        </li>)}
      </ul>)}
      <div className="dialog-actions"><button type="button" className="button" disabled={busy} onClick={close}>关闭</button></div>
    </>}
  </WorkspaceDialog>
}
