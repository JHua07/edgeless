import type { Asset, AssetUploadResponse } from '@edgeless/shared'
import * as Dialog from '@radix-ui/react-dialog'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { Download, Images, Upload } from 'lucide-react'
import { useRef, useState } from 'react'
import { api, HttpError, publicAssetUrl } from '../../api'
import { assetMarkdown, fileIcon, formatBytes, maxAssetSize } from '../../lib/files'
import { MediaPreview } from '../../lib/media-preview'
import { assetsKey, refreshDropAssets } from './asset-queries'

const filters = [
  { id: 'all', title: '全部' },
  { id: 'public', title: '公开外链', visibility: 'public' },
  { id: 'private', title: '仅私有', visibility: 'private' },
  { id: 'image', title: '图片', kind: 'image' },
  { id: 'file', title: '文件', kind: 'file' },
] as const
const pageSize = 50

export function Gallery() {
  const client = useQueryClient()
  const [filter, setFilter] = useState<(typeof filters)[number]['id']>('all')
  const [offset, setOffset] = useState(0)
  const [preview, setPreview] = useState<Asset | null>(null)
  const [pendingDelete, setPendingDelete] = useState<{ asset: Asset; refCount: number } | null>(null)
  const [feedback, setFeedback] = useState<{ message: string; error: boolean } | null>(null)
  const [busy, setBusy] = useState<string | null>(null)
  const [dragging, setDragging] = useState(false)
  const picker = useRef<HTMLInputElement>(null)
  const selected = filters.find(item => item.id === filter)!
  const assets = useQuery({
    queryKey: [...assetsKey, filter, offset],
    queryFn: ({ signal }) => api.assets({
      limit: pageSize, offset, visibility: 'visibility' in selected ? selected.visibility : 'all',
      kind: 'kind' in selected ? selected.kind : 'all',
    }, signal),
  })
  const report = (message: string, error = false) => setFeedback({ message, error })

  async function upload(files: File[]) {
    if (busy || !files.length) return
    setBusy('upload')
    let uploaded = 0
    let publishFailed = 0
    let uploadFailed = 0
    let keptPrivate = 0
    let oversized = 0
    try {
      for (const file of files) {
        if (file.size > maxAssetSize) {
          oversized++
          continue
        }
        let asset: AssetUploadResponse
        try { asset = await api.uploadAsset(file) }
        catch { uploadFailed++; continue }
        if (asset.visibility === 'public') {
          uploaded++
          continue
        }
        if (asset.deduplicated && asset.visibility === 'private' &&
            !window.confirm(`「${file.name}」检测到已有相同的私有文件，是否将其切换为公开图床外链？`)) {
          keptPrivate++
          continue
        }
        try {
          const published = await api.updateAsset(asset.id, { visibility: 'public' })
          refreshDropAssets(client, published.id, published)
          uploaded++
        } catch { publishFailed++ }
      }
      setOffset(0)
      await client.invalidateQueries({ queryKey: assetsKey })
      const messages = [`已公开 ${uploaded} 个文件。`]
      if (keptPrivate) messages.push(`${keptPrivate} 个相同文件保持私有。`)
      if (uploadFailed) messages.push(`${uploadFailed} 个上传失败。`)
      if (publishFailed) messages.push(`${publishFailed} 个已上传，可在图库手动设为公开。`)
      if (oversized) messages.push(`${oversized} 个文件超过 20 MiB。`)
      report(messages.join(''), Boolean(uploadFailed || publishFailed || oversized))
    } finally {
      setBusy(null)
    }
  }

  async function changeAsset(asset: Asset, rotateSlug: boolean) {
    setBusy(asset.id)
    try {
      const updated = await api.updateAsset(asset.id, rotateSlug
        ? { rotateSlug: true } : { visibility: asset.visibility === 'public' ? 'private' : 'public' })
      refreshDropAssets(client, updated.id, updated)
      await client.invalidateQueries({ queryKey: assetsKey })
      report(rotateSlug ? '已更新外链，原链接已失效。' : updated.visibility === 'public' ? '已设为公开' : '已设为私有')
    } catch {
      report('更新文件失败，请重试。', true)
    } finally {
      setBusy(null)
    }
  }

  async function remove(asset: Asset, force = false) {
    setBusy(asset.id)
    try {
      await api.deleteAsset(asset.id, force)
      refreshDropAssets(client, asset.id, null)
      setPendingDelete(null)
      if (assets.data?.items.length === 1) setOffset(Math.max(0, offset - pageSize))
      await client.invalidateQueries({ queryKey: assetsKey })
      report('文件已删除')
    } catch (error) {
      const details = error instanceof HttpError && error.status === 409 && error.error?.code === 'ASSET_IN_USE'
        ? error.error.details : null
      if (!force && details && typeof details === 'object' && 'refCount' in details && typeof details.refCount === 'number') {
        setPendingDelete({ asset, refCount: details.refCount })
      } else report('删除失败，请重试。', true)
    } finally {
      setBusy(null)
    }
  }

  async function copy(value: string) {
    try { await navigator.clipboard.writeText(value); report('已复制') }
    catch { report('复制失败，请检查浏览器的剪贴板权限。', true) }
  }

  const data = assets.data
  return (
    <section className="gallery" aria-label="图床图库">
      {data && <dl className="gallery-stats">
        <div><dt>文件总数</dt><dd>{data.stats.totalCount.toLocaleString('zh-CN')}</dd></div>
        <div><dt>公开外链</dt><dd>{data.stats.publicCount.toLocaleString('zh-CN')}</dd></div>
        <div><dt>存储占用</dt><dd>{formatBytes(data.stats.totalBytes)}</dd></div>
      </dl>}
      <div className="file-drop-zone gallery-upload" data-dragging={dragging}
        onDragOver={event => {
          if (!event.dataTransfer.types.includes('Files')) return
          event.preventDefault()
          event.dataTransfer.dropEffect = busy ? 'none' : 'copy'
          setDragging(!busy)
        }}
        onDragLeave={event => { if (!event.currentTarget.contains(event.relatedTarget as Node | null)) setDragging(false) }}
        onDrop={event => {
          if (!event.dataTransfer.files.length) return
          event.preventDefault()
          setDragging(false)
          void upload(Array.from(event.dataTransfer.files))
        }}>
        <input ref={picker} type="file" multiple hidden onChange={event => {
          void upload(Array.from(event.currentTarget.files ?? []))
          event.currentTarget.value = ''
        }} />
        <button className="button primary" disabled={busy !== null} onClick={() => picker.current?.click()}>
          <Upload size={16} />{busy === 'upload' ? '正在上传并发布…' : '上传文件'}
        </button>
        <p className="muted">可拖放文件至此。上传的文件默认公开。</p>
      </div>
      <div className="chip-list" aria-label="筛选图库">
        {filters.map(({ id, title }) => <button className="badge" aria-pressed={filter === id} key={id}
          onClick={() => { setFilter(id); setOffset(0) }}>{title}</button>)}
      </div>
      {feedback && <p className={feedback.error ? 'error' : 'copy-message'} role={feedback.error ? 'alert' : 'status'}>{feedback.message}</p>}
      {assets.isPending && <p className="muted" role="status">正在加载图库…</p>}
      {assets.isError && <div className="inline-status">
        <p className="error" role="alert">无法加载图库。</p>
        <button className="button" disabled={assets.isFetching} onClick={() => void assets.refetch()}>重试</button>
      </div>}
      {data?.items.length === 0 && <div className="empty-state"><Images size={25} /><p>当前筛选下暂无文件。</p></div>}
      {data && <ul className="gallery-grid">
        {data.items.map(asset => {
          const image = asset.mime.startsWith('image/')
          const Icon = fileIcon(asset.mime)
          const url = publicAssetUrl(asset, data.publicImageOrigin)
          const raw = url ? publicAssetUrl(asset, data.publicImageOrigin, 'raw') : null
          const aspectRatio = asset.width && asset.height ? Math.min(1.65, Math.max(.85, asset.width / asset.height)) : undefined
          return <li className="gallery-card" key={asset.id}>
            {image ? <button className="gallery-thumb" style={{ aspectRatio }}
              aria-label={`预览 ${asset.originalName}`} onClick={() => setPreview(asset)}>
              <img loading="lazy" src={api.assetContentUrl(asset.id, 'thumb')} alt={asset.originalName} />
            </button> : <div className="gallery-thumb"><Icon size={34} aria-hidden="true" /></div>}
            <div className="gallery-card-info">
              <div className="gallery-file-title">
                <h2 title={asset.originalName}>{asset.originalName}</h2>
                <span className="badge gallery-visibility" data-visibility={asset.visibility}>{asset.visibility === 'public' ? '公开' : '私有'}</span>
              </div>
              <p className="muted">{asset.width !== null && asset.height !== null && `${asset.width} × ${asset.height} · `}{formatBytes(asset.size)}</p>
              <div className="item-actions">
                <button disabled={busy !== null} onClick={() => void changeAsset(asset, false)}>
                  {asset.visibility === 'public' ? '设为私有' : '设为公开'}
                </button>
                {url && <>
                  <button onClick={() => void copy(url)}>复制链接</button>
                  <button onClick={() => void copy(assetMarkdown(asset.originalName, url, image))}>复制 Markdown</button>
                  {raw && <button onClick={() => void copy(raw)}>复制原文件链接</button>}
                  <button disabled={busy !== null} onClick={() => void changeAsset(asset, true)}>更新外链</button>
                </>}
                <a href={api.assetContentUrl(asset.id, 'raw')} download={asset.originalName}><Download size={14} />下载</a>
                <button disabled={busy !== null} className="danger" onClick={() => void remove(asset)}>删除</button>
              </div>
            </div>
          </li>
        })}
      </ul>}
      {(offset > 0 || data?.items.length === pageSize) && <nav className="item-actions" aria-label="图库分页">
        <button className="button" disabled={offset === 0} onClick={() => setOffset(value => value - pageSize)}>上一页</button>
        <button className="button" disabled={data?.items.length !== pageSize} onClick={() => setOffset(value => value + pageSize)}>下一页</button>
      </nav>}
      {preview && <MediaPreview id={preview.id} name={preview.originalName} mime={preview.mime} onClose={() => setPreview(null)} />}
      <Dialog.Root open={pendingDelete !== null} onOpenChange={open => { if (!open && !busy) setPendingDelete(null) }}>
        {pendingDelete && <Dialog.Portal>
          <Dialog.Overlay className="dialog-overlay" />
          <Dialog.Content className="dialog">
            <Dialog.Title>强制删除文件</Dialog.Title>
            <Dialog.Description>
              「{pendingDelete.asset.originalName}」仍有 {pendingDelete.refCount} 处引用。强制删除后，这些位置将无法访问文件。
            </Dialog.Description>
            {feedback?.error && <p className="action-error" role="alert">{feedback.message}</p>}
            <div className="dialog-actions">
              <Dialog.Close asChild><button className="button" disabled={busy !== null}>取消</button></Dialog.Close>
              <button className="button danger" disabled={busy !== null} onClick={() => void remove(pendingDelete.asset, true)}>
                {busy ? '正在删除…' : '强制删除'}
              </button>
            </div>
          </Dialog.Content>
        </Dialog.Portal>}
      </Dialog.Root>
    </section>
  )
}
