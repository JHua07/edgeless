import type { Asset, AssetUploadResponse } from '@edgeless/shared'
import * as Dialog from '@radix-ui/react-dialog'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import {
  Check, CheckSquare, Download, Globe, HardDrive, Images, Layers,
  Square, Trash2, Upload, X, ZoomIn, ZoomOut,
} from 'lucide-react'
import { useRef, useState } from 'react'
import type { CSSProperties } from 'react'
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
const zoomStorageKey = 'edgeless:gallery:zoom'
const minZoom = 135
const maxZoom = 340
const defaultZoom = 220

function readGalleryZoom() {
  try {
    const value = Number(globalThis.localStorage?.getItem(zoomStorageKey))
    if (Number.isFinite(value) && value >= minZoom && value <= maxZoom) return Math.round(value)
  } catch {
    // Storage unavailable.
  }
  return defaultZoom
}

function saveGalleryZoom(value: number) {
  try {
    globalThis.localStorage?.setItem(zoomStorageKey, String(value))
  } catch {
    // Optional preference.
  }
}

export function Gallery() {
  const client = useQueryClient()
  const [filter, setFilter] = useState<(typeof filters)[number]['id']>('all')
  const [offset, setOffset] = useState(0)
  const [zoom, setZoom] = useState(readGalleryZoom)
  const [selecting, setSelecting] = useState(false)
  const [selectedIds, setSelectedIds] = useState<string[]>([])
  const [preview, setPreview] = useState<Asset | null>(null)
  const [pendingDelete, setPendingDelete] = useState<{ assets: { asset: Asset; refCount: number }[] } | null>(null)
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

  const items = assets.data?.items ?? []
  const visibleIds = new Set(items.map(item => item.id))
  const activeSelectedIds = selectedIds.filter(id => visibleIds.has(id))
  const selectedSet = new Set(activeSelectedIds)
  const allSelected = items.length > 0 && activeSelectedIds.length === items.length
  const compactGrid = zoom <= 165

  function updateZoom(next: number) {
    const clamped = Math.max(minZoom, Math.min(maxZoom, Math.round(next)))
    setZoom(clamped)
    saveGalleryZoom(clamped)
  }

  function toggleSelect(id: string) {
    setSelecting(true)
    setSelectedIds(current => current.includes(id) ? current.filter(item => item !== id) : [...current, id])
  }

  function exitSelection() {
    setSelecting(false)
    setSelectedIds([])
  }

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

  async function removeAssets(targets: Asset[], force = false) {
    if (!targets.length) return
    setBusy(targets.length === 1 ? targets[0]!.id : 'batch-delete')
    let deleted = 0
    let failed = 0
    const inUse: { asset: Asset; refCount: number }[] = []
    const deletedIds = new Set<string>()
    try {
      for (const asset of targets) {
        try {
          await api.deleteAsset(asset.id, force)
          refreshDropAssets(client, asset.id, null)
          deleted++
          deletedIds.add(asset.id)
        } catch (error) {
          const details = error instanceof HttpError && error.status === 409 && error.error?.code === 'ASSET_IN_USE'
            ? error.error.details : null
          if (!force && details && typeof details === 'object' && 'refCount' in details && typeof details.refCount === 'number') {
            inUse.push({ asset, refCount: details.refCount })
          } else {
            failed++
          }
        }
      }
      if (deletedIds.size > 0) {
        setSelectedIds(current => current.filter(id => !deletedIds.has(id)))
        if (items.length <= deletedIds.size && offset > 0) {
          setOffset(Math.max(0, offset - pageSize))
        }
        await client.invalidateQueries({ queryKey: assetsKey })
      }
      if (inUse.length > 0) {
        setPendingDelete({ assets: inUse })
      } else {
        setPendingDelete(null)
        if (targets.length > 1 && failed === 0) exitSelection()
      }
      if (deleted > 0 || failed > 0) {
        const parts: string[] = []
        if (deleted > 0) parts.push(targets.length === 1 ? '文件已删除' : `已删除 ${deleted} 个文件`)
        if (inUse.length > 0) parts.push(`${inUse.length} 个文件仍被引用待确认`)
        if (failed > 0) parts.push(`${failed} 个删除失败`)
        report(parts.join('，'), failed > 0)
      }
    } finally {
      setBusy(null)
    }
  }

  async function copy(value: string) {
    try { await navigator.clipboard.writeText(value); report('已复制') }
    catch { report('复制失败，请检查浏览器的剪贴板权限。', true) }
  }

  const data = assets.data
  const selectedAssets = items.filter(item => selectedSet.has(item.id))

  return (
    <section className="gallery" aria-label="图床图库">
      {data && <dl className="gallery-stats">
        <div className="gallery-stat-card">
          <span className="gallery-stat-icon" aria-hidden="true"><Layers size={16} /></span>
          <div><dt>文件总数</dt><dd>{data.stats.totalCount.toLocaleString('zh-CN')}</dd></div>
        </div>
        <div className="gallery-stat-card">
          <span className="gallery-stat-icon" data-tone="accent" aria-hidden="true"><Globe size={16} /></span>
          <div><dt>公开外链</dt><dd>{data.stats.publicCount.toLocaleString('zh-CN')}</dd></div>
        </div>
        <div className="gallery-stat-card">
          <span className="gallery-stat-icon" data-tone="warm" aria-hidden="true"><HardDrive size={16} /></span>
          <div><dt>存储占用</dt><dd>{formatBytes(data.stats.totalBytes)}</dd></div>
        </div>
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
        <p className="muted">可拖放文件至此（≤ 20 MiB），上传默认生成公开外链。</p>
      </div>

      <div className="gallery-toolbar">
        <div className="chip-list" aria-label="筛选图库">
          {filters.map(({ id, title }) => <button className="badge" aria-pressed={filter === id} key={id}
            onClick={() => { setFilter(id); setOffset(0); setSelectedIds([]) }}>{title}</button>)}
        </div>
        <div className="gallery-controls">
          <div className="gallery-zoom-control" role="group" aria-label="缩放图库网格">
            <button type="button" className="icon-button" aria-label="缩小图库缩略图" title="缩小缩略图"
              disabled={zoom <= minZoom} onClick={() => updateZoom(zoom - 35)}>
              <ZoomOut size={16} aria-hidden="true" />
            </button>
            <input type="range" min={minZoom} max={maxZoom} step={5} value={zoom}
              aria-label="图库缩略图大小" onChange={event => updateZoom(Number(event.target.value))} />
            <button type="button" className="icon-button" aria-label="放大图库缩略图" title="放大缩略图"
              disabled={zoom >= maxZoom} onClick={() => updateZoom(zoom + 35)}>
              <ZoomIn size={16} aria-hidden="true" />
            </button>
          </div>
          <button type="button" className="button gallery-select-toggle" aria-pressed={selecting}
            disabled={items.length === 0 && !selecting}
            onClick={() => selecting ? exitSelection() : setSelecting(true)}>
            <CheckSquare size={15} aria-hidden="true" />{selecting ? '完成管理' : '批量管理'}
          </button>
        </div>
      </div>

      {selecting && (
        <div className="gallery-batch-bar" role="region" aria-label="批量操作">
          <span className="gallery-batch-count">已选 <strong>{activeSelectedIds.length}</strong> / {items.length} 项</span>
          <div className="gallery-batch-actions">
            <button type="button" className="button" disabled={busy !== null || items.length === 0}
              onClick={() => setSelectedIds(allSelected ? [] : items.map(item => item.id))}>
              {allSelected ? <Square size={14} aria-hidden="true" /> : <CheckSquare size={14} aria-hidden="true" />}
              {allSelected ? '取消全选' : '全选本页'}
            </button>
            <button type="button" className="button danger"
              disabled={busy !== null || selectedAssets.length === 0}
              onClick={() => void removeAssets(selectedAssets)}>
              <Trash2 size={14} aria-hidden="true" />
              {busy === 'batch-delete' ? '正在删除…' : `批量删除${selectedAssets.length ? ` (${selectedAssets.length})` : ''}`}
            </button>
            <button type="button" className="icon-button" aria-label="退出批量管理" onClick={exitSelection}>
              <X size={16} aria-hidden="true" />
            </button>
          </div>
        </div>
      )}

      {feedback && <p className={feedback.error ? 'error' : 'copy-message'} role={feedback.error ? 'alert' : 'status'}>{feedback.message}</p>}
      {assets.isPending && <p className="muted" role="status">正在加载图库…</p>}
      {assets.isError && <div className="inline-status">
        <p className="error" role="alert">无法加载图库。</p>
        <button className="button" disabled={assets.isFetching} onClick={() => void assets.refetch()}>重试</button>
      </div>}
      {data?.items.length === 0 && <div className="empty-state">
        <span className="empty-icon"><Images size={24} /></span>
        <h2>当前筛选下暂无文件</h2>
        <p>拖入或点击上传图片与文档，支持缩放浏览与一键外链。</p>
      </div>}
      {data && data.items.length > 0 && (
        <ul className="gallery-grid" data-compact={compactGrid ? 'true' : undefined}
          style={{ '--gallery-col': `${zoom}px` } as CSSProperties}>
          {data.items.map(asset => {
            const image = asset.mime.startsWith('image/')
            const Icon = fileIcon(asset.mime)
            const url = publicAssetUrl(asset, data.publicImageOrigin)
            const raw = url ? publicAssetUrl(asset, data.publicImageOrigin, 'raw') : null
            const aspectRatio = asset.width && asset.height ? Math.min(1.65, Math.max(.82, asset.width / asset.height)) : undefined
            const checked = selectedSet.has(asset.id)
            return <li className="gallery-card" key={asset.id} data-selected={checked ? 'true' : undefined}>
              <div className="gallery-thumb-wrap">
                <button type="button" className="gallery-check" aria-label={checked ? `取消选中 ${asset.originalName}` : `选中 ${asset.originalName}`}
                  aria-pressed={checked} data-visible={selecting || checked ? 'true' : undefined}
                  onClick={() => toggleSelect(asset.id)}>
                  {checked && <Check size={13} strokeWidth={2.75} aria-hidden="true" />}
                </button>
                {image ? <button className="gallery-thumb" style={{ aspectRatio }}
                  aria-label={selecting ? `选中 ${asset.originalName}` : `预览 ${asset.originalName}`}
                  onClick={() => selecting ? toggleSelect(asset.id) : setPreview(asset)}>
                  <img loading="lazy" src={api.assetContentUrl(asset.id, 'thumb')} alt={asset.originalName} />
                </button> : <button type="button" className="gallery-thumb"
                  aria-label={selecting ? `选中 ${asset.originalName}` : `预览 ${asset.originalName}`}
                  onClick={() => selecting ? toggleSelect(asset.id) : setPreview(asset)}>
                  <Icon size={34} aria-hidden="true" />
                </button>}
              </div>
              <div className="gallery-card-info">
                <div className="gallery-file-title">
                  <h2 title={asset.originalName}>{asset.originalName}</h2>
                  <span className="badge gallery-visibility" data-visibility={asset.visibility}>{asset.visibility === 'public' ? '公开' : '私有'}</span>
                </div>
                <p className="muted">{asset.width !== null && asset.height !== null && `${asset.width} × ${asset.height} · `}{formatBytes(asset.size)}</p>
                {!compactGrid && <div className="item-actions">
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
                  <button disabled={busy !== null} className="danger" onClick={() => void removeAssets([asset])}>删除</button>
                </div>}
              </div>
            </li>
          })}
        </ul>
      )}
      {(offset > 0 || data?.items.length === pageSize) && <nav className="item-actions" aria-label="图库分页">
        <button className="button" disabled={offset === 0} onClick={() => { setOffset(value => value - pageSize); setSelectedIds([]) }}>上一页</button>
        <button className="button" disabled={data?.items.length !== pageSize} onClick={() => { setOffset(value => value + pageSize); setSelectedIds([]) }}>下一页</button>
      </nav>}
      {preview && <MediaPreview id={preview.id} name={preview.originalName} mime={preview.mime} size={preview.size} onClose={() => setPreview(null)} />}
      <Dialog.Root open={pendingDelete !== null} onOpenChange={open => { if (!open && !busy) setPendingDelete(null) }}>
        {pendingDelete && <Dialog.Portal>
          <Dialog.Overlay className="dialog-overlay" />
          <Dialog.Content className="dialog">
            <Dialog.Title>{pendingDelete.assets.length === 1 ? '强制删除文件' : `强制删除 ${pendingDelete.assets.length} 个被引用文件`}</Dialog.Title>
            <Dialog.Description>
              {pendingDelete.assets.length === 1
                ? `「${pendingDelete.assets[0]!.asset.originalName}」仍有 ${pendingDelete.assets[0]!.refCount} 处引用。强制删除后，这些位置将无法访问文件。`
                : `所选中有 ${pendingDelete.assets.length} 个文件仍被笔记、历史快照或中转站引用。强制删除后，这些位置将无法访问对应文件。`}
            </Dialog.Description>
            {feedback?.error && <p className="action-error" role="alert">{feedback.message}</p>}
            <div className="dialog-actions">
              <Dialog.Close asChild><button className="button" disabled={busy !== null}>保留引用文件</button></Dialog.Close>
              <button className="button danger" disabled={busy !== null}
                onClick={() => void removeAssets(pendingDelete.assets.map(item => item.asset), true)}>
                {busy ? '正在删除…' : pendingDelete.assets.length === 1 ? '强制删除' : '全部强制删除'}
              </button>
            </div>
          </Dialog.Content>
        </Dialog.Portal>}
      </Dialog.Root>
    </section>
  )
}
