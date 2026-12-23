import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { DatabaseBackup, Download } from 'lucide-react'
import { api, HttpError } from '../../api'
import { isAndroidNativeBridgeAvailable, requestAndroid } from '../../lib/android-native'
import { formatBytes, formatTime } from '../../lib/files'

const backupKey = ['backup-status'] as const

export async function downloadBackup() {
  // DownloadManager needs an HTTP URL. Keep the archive out of WebView memory.
  if (isAndroidNativeBridgeAvailable()) {
    await requestAndroid('downloadBackup')
    return
  }
  const response = await fetch(api.backupDownloadUrl(), { credentials: 'same-origin', cache: 'no-store' })
  if (!response.ok) {
    void response.body?.cancel().catch(() => {})
    throw new HttpError(response.status)
  }
  const archive = await response.blob()
  const filename = response.headers.get('Content-Disposition')?.match(/filename="([^"]+)"/i)?.[1]
  const url = URL.createObjectURL(archive)
  const link = document.createElement('a')
  link.href = url
  link.download = filename ?? 'edgeless-backup.tar.gz'
  document.body.append(link)
  try {
    link.click()
  } finally {
    link.remove()
    window.setTimeout(() => URL.revokeObjectURL(url), 60_000)
  }
}

function downloadError(error: Error) {
  if (error instanceof HttpError) {
    switch (error.status) {
      case 401: return '登录已失效，请重新登录后下载备份。'
      case 429: return '下载请求过于频繁，请稍后重试。'
      case 503: return '备份服务暂不可用，请稍后重试。'
    }
  }
  return '无法下载全量备份，请检查网络后重试。'
}

export function BackupSettings() {
  const client = useQueryClient()
  const status = useQuery({ queryKey: backupKey, queryFn: ({ signal }) => api.backupStatus(signal) })
  const backup = useMutation({
    mutationFn: api.runBackup,
    onSuccess: () => client.invalidateQueries({ queryKey: backupKey }),
  })
  const download = useMutation({ mutationFn: downloadBackup })
  const data = status.data

  return (
    <section className="settings-section" aria-labelledby="backup-title">
      <div className="section-heading">
        <div className="section-icon"><DatabaseBackup size={19} aria-hidden="true" /></div>
        <h2 id="backup-title">数据备份与容灾</h2>
      </div>
      {status.isPending && <p className="muted" role="status">正在加载备份状态…</p>}
      {status.isError && <div className="inline-status">
        <p className="error" role="alert">无法加载备份状态。</p>
        <button className="button" onClick={() => void status.refetch()}>重试</button>
      </div>}
      {data && <>
        <dl className="backup-stats">
          <div><dt>数据库</dt><dd>{formatBytes(data.dbBytes)}</dd></div>
          <div><dt>文件存储</dt><dd>{formatBytes(data.assetBytes)} · {data.assetCount} 个文件</dd></div>
          <div><dt>最近备份</dt><dd>{data.lastBackupAt === null ? '暂无' : formatTime(data.lastBackupAt)}</dd></div>
          <div><dt>最近垃圾回收</dt><dd>{data.lastGcAt === null ? '暂无' : formatTime(data.lastGcAt)}</dd></div>
        </dl>
        <h3 className="snapshots-title">近期 SQLite 快照</h3>
        {data.backups.length ? <ul className="settings-list">
          {data.backups.map(item => <li className="settings-row" key={item.name}>
            <span className="row-details">{item.name}</span>
            <span className="timestamps">{formatBytes(item.size)} · {formatTime(item.createdAt)}</span>
          </li>)}
        </ul> : <p className="muted">暂无快照。</p>}
      </>}
      <div className="backup-actions">
        <button className="button primary" disabled={backup.isPending} onClick={() => backup.mutate()}>
          {backup.isPending ? '正在备份…' : '立即备份'}
        </button>
        <button className="button" disabled={download.isPending} onClick={() => download.mutate()}>
          <Download size={16} />{download.isPending ? '正在获取全量备份…' : '一键下载全量备份 (.tar.gz)'}
        </button>
      </div>
      {download.isError && <p className="error" role="alert">{downloadError(download.error)}</p>}
      {backup.isSuccess && <p className="copy-message" role="status">备份已创建</p>}
      {backup.isError && <p className="error" role="alert">创建备份失败，请重试。</p>}
    </section>
  )
}
