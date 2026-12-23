import type { Asset, AssetUploadResponse } from '@edgeless/shared'
import * as Dialog from '@radix-ui/react-dialog'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import {
  Check, CheckCircle2, Copy, Download, Globe, HardDrive, Images, Layers,
  Link2, Lock, RefreshCw, Trash2, Upload, ZoomIn, ZoomOut,
} from 'lucide-react'
import { useEffect, useRef, useState } from 'react'
import type { CSSProperties, MouseEvent as ReactMouseEvent, PointerEvent as ReactPointerEvent } from 'react'
import { api, HttpError, publicAssetUrl } from '../../api'
import { assetMarkdown, fileIcon, formatBytes, maxAssetSize } from '../../lib/files'
import { GlancePreview } from '../../lib/glance-preview'
import { assetsKey, refreshDropAssets } from './asset-queries'

const filters = [
  { id: 'all', title: '全部' },
  { id: 'public', title: '公开外链', visibility: 'public' },
  { id: 'private', title: '仅私有', visibility: 'private' },
  { id: 'image', title: '图片', kind: 'image' },
  { id: 'file', title: '文件', kind: 'file' },
] as const
const pageSize = 50
const zoomStorageKey = 'edgeless:gallery:zoom-level'
const zoomLevels = [
  { mobile: 5, tablet: 6, desktop: 8, label: '极密' },
  { mobile: 4, tablet: 5, desktop: 6, label: '紧凑' },
  { mobile: 3, tablet: 4, desktop: 5, label: '标准' },
  { mobile: 2, tablet: 3, desktop: 4, label: '大图' },
  { mobile: 1, tablet: 2, desktop: 3, label: '特大' },
] as const
const minZoomLevel = 0
const maxZoomLevel = zoomLevels.length - 1
const defaultZoomLevel = 2
const longPressMs = 400
const moveCancelPx = 10

function readGalleryZoomLevel() {
  try {
    const raw = globalThis.localStorage?.getItem(zoomStorageKey)
    if (raw !== null) {
      const value = Number(raw)
      if (Number.isInteger(value) && value >= minZoomLevel && value <= maxZoomLevel) return value
    }
  } catch {
    // Storage unavailable.
  }
  return defaultZoomLevel
}

function saveGalleryZoomLevel(level: number) {
  try {
    globalThis.localStorage?.setItem(zoomStorageKey, String(level))
  } catch {
    // Optional preference.
  }
}

function assetIdAtPoint(clientX: number, clientY: number): string | null {
  if (typeof document.elementFromPoint !== 'function') return null
  const hit = document.elementFromPoint(clientX, clientY)
  if (!hit || !(hit instanceof Element)) return null
  return hit.closest<HTMLElement>('[data-asset-id]')?.dataset.assetId ?? null
}

export function Gallery() {
  const client = useQueryClient()
  const [filter, setFilter] = useState<(typeof filters)[number]['id']>('all')
  const [offset, setOffset] = useState(0)
  const [zoomLevel, setZoomLevel] = useState(readGalleryZoomLevel)
  const [selecting, setSelecting] = useState(false)
  const [selectedIds, setSelectedIds] = useState<string[]>([])
  const [previewId, setPreviewId] = useState<string | null>(null)
  const previewIdRef = useRef(previewId)
  const deleteInFlight = useRef(false)
  const [confirmDelete, setConfirmDelete] = useState<Asset[] | null>(null)
  const [pendingDelete, setPendingDelete] = useState<{ assets: { asset: Asset; refCount: number }[] } | null>(null)
  const [feedback, setFeedback] = useState<{ message: string; error: boolean } | null>(null)
  const [previewFeedback, setPreviewFeedback] = useState<string | null>(null)
  const [busy, setBusy] = useState<string | null>(null)
  const [dragging, setDragging] = useState(false)
  const [swipingSelect, setSwipingSelect] = useState(false)
  const picker = useRef<HTMLInputElement>(null)
  const lastAnchorId = useRef<string | null>(null)
  const suppressClickId = useRef<string | null>(null)
  const pressSession = useRef<{
    pointerId: number
    pointerType: string
    startId: string
    startIndex: number
    startX: number
    startY: number
    timer: ReturnType<typeof setTimeout> | null
    swipeActive: boolean
    targetState: boolean
    baseSelected: Set<string>
  } | null>(null)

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
  const hasItems = items.length > 0
  const itemsRef = useRef(items)
  itemsRef.current = items
  const offsetRef = useRef(offset)
  offsetRef.current = offset
  const visibleIds = new Set(items.map(item => item.id))
  const activeSelectedIds = selectedIds.filter(id => visibleIds.has(id))
  const selectedSet = new Set(activeSelectedIds)
  const selectedSetRef = useRef(selectedSet)
  selectedSetRef.current = selectedSet
  const allSelected = items.length > 0 && activeSelectedIds.length === items.length
  const zoomPreset = zoomLevels[zoomLevel] ?? zoomLevels[defaultZoomLevel]
  const compactGrid = zoomLevel <= 1
  const selectedAssets = items.filter(item => selectedSet.has(item.id))
  const previewIndex = previewId ? items.findIndex(item => item.id === previewId) : -1
  const previewAsset = previewIndex >= 0 ? items[previewIndex]! : null

  function showPreview(id: string | null) {
    previewIdRef.current = id
    setPreviewId(id)
    setPreviewFeedback(null)
  }

  useEffect(() => {
    if (assets.data && previewId && !previewAsset && previewIdRef.current === previewId) showPreview(null)
  }, [assets.data, previewAsset, previewId])

  function clearPressTimer() {
    if (pressSession.current?.timer) {
      clearTimeout(pressSession.current.timer)
      pressSession.current.timer = null
    }
  }

  useEffect(() => {
    function finish(event: PointerEvent) {
      if (pressSession.current?.pointerId !== event.pointerId) return
      if (event.type === 'pointercancel') suppressClickId.current = null
      clearPressTimer()
      pressSession.current = null
      setSwipingSelect(false)
    }
    function resetClick() {
      if (!pressSession.current) suppressClickId.current = null
    }
    window.addEventListener('pointerdown', resetClick, true)
    window.addEventListener('pointerup', finish, true)
    window.addEventListener('pointercancel', finish, true)
    return () => {
      clearPressTimer()
      window.removeEventListener('pointerdown', resetClick, true)
      window.removeEventListener('pointerup', finish, true)
      window.removeEventListener('pointercancel', finish, true)
    }
  }, [])

  const gridRef = useRef<HTMLUListElement>(null)
  useEffect(() => {
    const grid = gridRef.current
    if (!grid) return
    function preserveSweep(event: TouchEvent) {
      if (pressSession.current?.swipeActive && event.cancelable) event.preventDefault()
    }
    grid.addEventListener('touchmove', preserveSweep, { passive: false })
    return () => grid.removeEventListener('touchmove', preserveSweep)
  }, [hasItems])

  // Keyboard shortcuts for native desktop photo album ergonomics.
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.defaultPrevented || previewAsset || confirmDelete || pendingDelete) return
      const target = event.target as HTMLElement | null
      if (target && (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA' || target.isContentEditable)) return
      if (event.key === 'Escape' && selecting) {
        event.preventDefault()
        setSelecting(false)
        setSelectedIds([])
        lastAnchorId.current = null
        return
      }
      if ((event.key === 'Delete' || event.key === 'Backspace') && selectedAssets.length > 0 && busy === null) {
        event.preventDefault()
        setConfirmDelete(selectedAssets)
        return
      }
      if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'a' && selecting && items.length > 0) {
        event.preventDefault()
        setSelectedIds(items.map(item => item.id))
      }
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [busy, confirmDelete, items, pendingDelete, previewAsset, selectedAssets, selecting])

  function updateZoomLevel(next: number) {
    const clamped = Math.max(minZoomLevel, Math.min(maxZoomLevel, Math.round(next)))
    setZoomLevel(clamped)
    saveGalleryZoomLevel(clamped)
  }

  function applyRangeSelection(startIndex: number, endIndex: number, targetState: boolean, base: Set<string>) {
    const list = itemsRef.current
    const from = Math.max(0, Math.min(startIndex, endIndex))
    const to = Math.min(list.length - 1, Math.max(startIndex, endIndex))
    const next = new Set(base)
    for (let index = from; index <= to; index++) {
      const id = list[index]?.id
      if (!id) continue
      if (targetState) next.add(id)
      else next.delete(id)
    }
    setSelectedIds(Array.from(next))
  }

  function toggleSelect(id: string, shiftKey = false) {
    const index = items.findIndex(item => item.id === id)
    if (index < 0) return
    setSelecting(true)
    if (shiftKey && lastAnchorId.current) {
      const anchorIndex = items.findIndex(item => item.id === lastAnchorId.current)
      if (anchorIndex >= 0) {
        applyRangeSelection(anchorIndex, index, true, selectedSet)
        lastAnchorId.current = id
        return
      }
    }
    const nextSelected = selectedSet.has(id)
      ? activeSelectedIds.filter(item => item !== id)
      : [...activeSelectedIds, id]
    setSelectedIds(nextSelected)
    lastAnchorId.current = id
  }

  function exitSelection() {
    setSelecting(false)
    setSelectedIds([])
    lastAnchorId.current = null
  }

  function handleTilePointerDown(event: ReactPointerEvent<HTMLElement>, assetId: string, index: number) {
    if (pressSession.current) return
    if (event.button !== 0 && event.pointerType === 'mouse') return
    if ((event.target as HTMLElement).closest('.gallery-quick-copy')) return
    clearPressTimer()
    const baseSelected = new Set(selectedSetRef.current)
    const targetState = !baseSelected.has(assetId)
    const session = {
      pointerId: event.pointerId,
      pointerType: event.pointerType,
      startId: assetId,
      startIndex: index,
      startX: event.clientX,
      startY: event.clientY,
      timer: null as ReturnType<typeof setTimeout> | null,
      swipeActive: false,
      targetState,
      baseSelected,
    }
    pressSession.current = session

    if (event.pointerType !== 'mouse') {
      session.timer = setTimeout(() => {
        if (pressSession.current !== session) return
        session.timer = null
        session.swipeActive = true
        suppressClickId.current = assetId
        setSelecting(true)
        setSwipingSelect(true)
        applyRangeSelection(index, index, session.targetState, session.baseSelected)
        lastAnchorId.current = assetId
        try { navigator.vibrate?.(12) } catch { /* Optional haptics. */ }
      }, selecting ? 220 : longPressMs)
    }
  }

  function handleGridPointerMove(event: ReactPointerEvent<HTMLUListElement>) {
    const session = pressSession.current
    if (!session || session.pointerId !== event.pointerId) return
    const dist = Math.hypot(event.clientX - session.startX, event.clientY - session.startY)

    if (!session.swipeActive) {
      if (session.pointerType !== 'mouse') {
        if (dist > moveCancelPx) {
          clearPressTimer()
          pressSession.current = null
        }
        return
      }
      // Desktop mouse drag across tiles when already in selection mode starts smooth range sweep.
      if (selecting && dist > 8) {
        session.swipeActive = true
        suppressClickId.current = session.startId
        setSwipingSelect(true)
        applyRangeSelection(session.startIndex, session.startIndex, session.targetState, session.baseSelected)
      } else {
        return
      }
    }

    const hitId = assetIdAtPoint(event.clientX, event.clientY)
    if (!hitId) return
    const hitIndex = itemsRef.current.findIndex(item => item.id === hitId)
    if (hitIndex >= 0) {
      applyRangeSelection(session.startIndex, hitIndex, session.targetState, session.baseSelected)
      lastAnchorId.current = hitId
    }
  }

  function shouldSuppressClick(event: ReactMouseEvent, assetId: string) {
    if (event.detail === 0 || suppressClickId.current !== assetId) return false
    suppressClickId.current = null
    return true
  }

  function handleTileClick(event: ReactMouseEvent<HTMLButtonElement>, asset: Asset) {
    if (shouldSuppressClick(event, asset.id)) return
    if (selecting || event.shiftKey) {
      toggleSelect(asset.id, event.shiftKey)
      return
    }
    showPreview(asset.id)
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
    setPreviewFeedback(null)
    try {
      const updated = await api.updateAsset(asset.id, rotateSlug
        ? { rotateSlug: true } : { visibility: asset.visibility === 'public' ? 'private' : 'public' })
      refreshDropAssets(client, updated.id, updated)
      await client.invalidateQueries({ queryKey: assetsKey })
      report(rotateSlug ? '已更新外链，原链接已失效。' : updated.visibility === 'public' ? '已设为公开' : '已设为私有')
    } catch {
      const message = '更新文件失败，请重试。'
      if (previewIdRef.current === asset.id) setPreviewFeedback(message)
      else report(message, true)
    } finally {
      setBusy(null)
    }
  }

  async function removeAssets(targets: Asset[], force = false) {
    if (!targets.length || deleteInFlight.current) return
    deleteInFlight.current = true
    setConfirmDelete(null)
    setPendingDelete(null)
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
          if (!force && details && typeof details === 'object' && 'refCount' in details &&
              typeof details.refCount === 'number' && Number.isInteger(details.refCount) && details.refCount > 0) {
            inUse.push({ asset, refCount: details.refCount })
          } else {
            failed++
          }
        }
      }
      if (deletedIds.size > 0) {
        const currentItems = itemsRef.current
        const currentPreviewId = previewIdRef.current
        const remaining = currentItems.filter(item => !deletedIds.has(item.id))
        if (currentPreviewId && deletedIds.has(currentPreviewId)) {
          const index = currentItems.findIndex(item => item.id === currentPreviewId)
          showPreview(remaining[Math.min(index, remaining.length - 1)]?.id ?? null)
        }
        setSelectedIds(current => current.filter(id => !deletedIds.has(id)))
        if (currentItems.length > 0 && remaining.length === 0 && offset > 0 && offsetRef.current === offset) {
          setOffset(Math.max(0, offset - pageSize))
        }
        await client.invalidateQueries({ queryKey: assetsKey })
      }
      if (inUse.length > 0) {
        setPendingDelete({ assets: inUse })
      } else {
        setPendingDelete(null)
        if (selecting && failed === 0 && [...selectedSetRef.current].every(id => deletedIds.has(id))) {
          exitSelection()
        }
      }
      if (deleted > 0 || failed > 0) {
        const parts: string[] = []
        if (deleted > 0) parts.push(deleted === 1 ? '已删除 1 个文件' : `已删除 ${deleted} 个文件`)
        if (inUse.length > 0) parts.push(`${inUse.length} 个仍被笔记引用待确认`)
        if (failed > 0) parts.push(`${failed} 个删除失败`)
        report(parts.join('，'), failed > 0)
      }
    } finally {
      deleteInFlight.current = false
      setBusy(null)
    }
  }

  async function copy(value: string, label = '已复制', previewAssetId?: string) {
    if (previewAssetId) setPreviewFeedback(null)
    try { await navigator.clipboard.writeText(value); report(label) }
    catch {
      const message = '复制失败，请检查浏览器的剪贴板权限。'
      if (previewAssetId && previewIdRef.current === previewAssetId) setPreviewFeedback(message)
      else report(message, true)
    }
  }

  const data = assets.data
  const hasNextPage = data?.hasMore ?? (data?.items.length === pageSize)
  const confirmBytes = confirmDelete?.reduce((sum, asset) => sum + asset.size, 0) ?? 0
  const previewUrl = previewAsset && data ? publicAssetUrl(previewAsset, data.publicImageOrigin) : null
  const previewRawUrl = previewAsset && data && previewUrl ? publicAssetUrl(previewAsset, data.publicImageOrigin, 'raw') : null

  return (
    <section className="gallery" data-selecting={selecting ? 'true' : undefined} aria-label="图床图库">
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
        <p className="muted">拖入或上传（≤ 20 MiB）；轻点查看大图，手机长按或电脑悬停勾选即可像相册一样批量删除。</p>
      </div>

      <div className="gallery-toolbar">
        <div className="chip-list" aria-label="筛选图库">
          {filters.map(({ id, title }) => <button className="badge" aria-pressed={filter === id} key={id}
            onClick={() => { setFilter(id); setOffset(0); exitSelection() }}>{title}</button>)}
        </div>
        <div className="gallery-controls">
          <div className="gallery-zoom-control" role="group" aria-label="缩放图库网格">
            <button type="button" className="icon-button" aria-label="缩小图库缩略图" title="每行显示更多"
              disabled={zoomLevel <= minZoomLevel} onClick={() => updateZoomLevel(zoomLevel - 1)}>
              <ZoomOut size={16} aria-hidden="true" />
            </button>
            <input type="range" min={minZoomLevel} max={maxZoomLevel} step={1} value={zoomLevel}
              aria-label="图库缩略图大小" aria-valuetext={zoomPreset.label}
              onChange={event => updateZoomLevel(Number(event.target.value))} />
            <button type="button" className="icon-button" aria-label="放大图库缩略图" title="每行显示更少"
              disabled={zoomLevel >= maxZoomLevel} onClick={() => updateZoomLevel(zoomLevel + 1)}>
              <ZoomIn size={16} aria-hidden="true" />
            </button>
          </div>
          <button type="button" className="button gallery-select-toggle" aria-pressed={selecting}
            disabled={items.length === 0 && !selecting}
            onClick={() => selecting ? exitSelection() : setSelecting(true)}>
            <CheckCircle2 size={15} aria-hidden="true" />{selecting ? '完成' : '选择'}
          </button>
        </div>
      </div>

      {feedback && <p className={feedback.error ? 'error' : 'copy-message'} role={feedback.error ? 'alert' : 'status'}>{feedback.message}</p>}
      {assets.isPending && <p className="muted" role="status">正在加载图库…</p>}
      {assets.isError && <div className="inline-status">
        <p className="error" role="alert">无法加载图库。</p>
        <button className="button" disabled={assets.isFetching} onClick={() => void assets.refetch()}>重试</button>
      </div>}
      {data?.items.length === 0 && <div className="empty-state">
        <span className="empty-icon"><Images size={24} /></span>
        <h2>当前筛选下暂无文件</h2>
        <p>拖入或点击上传图片与文档，支持相册式缩放浏览、长按滑选和一键外链。</p>
      </div>}

      {data && data.items.length > 0 && (
        <ul ref={gridRef} className="gallery-grid" data-compact={compactGrid ? 'true' : undefined}
          data-zoom-level={zoomLevel}
          data-swiping={swipingSelect ? 'true' : undefined}
          style={{
            '--gallery-cols-mobile': String(zoomPreset.mobile),
            '--gallery-cols-tablet': String(zoomPreset.tablet),
            '--gallery-cols-desktop': String(zoomPreset.desktop),
          } as CSSProperties}
          onPointerMove={handleGridPointerMove}>
          {data.items.map((asset, index) => {
            const image = asset.mime.startsWith('image/')
            const Icon = fileIcon(asset.mime)
            const url = publicAssetUrl(asset, data.publicImageOrigin)
            const checked = selectedSet.has(asset.id)
            return (
              <li className="gallery-tile" key={asset.id} data-asset-id={asset.id}
                data-selected={checked ? 'true' : undefined}
                data-kind={image ? 'image' : 'file'}
                onPointerDown={event => handleTilePointerDown(event, asset.id, index)}
                onContextMenu={event => {
                  if (selecting || pressSession.current) event.preventDefault()
                }}>
                <div className="gallery-tile-frame">
                  <button type="button" className="gallery-check"
                    aria-label={checked ? `取消选中 ${asset.originalName}` : `选中 ${asset.originalName}`}
                    aria-pressed={checked}
                    data-visible={selecting || checked ? 'true' : undefined}
                    onClick={event => {
                      event.stopPropagation()
                      if (!shouldSuppressClick(event, asset.id)) toggleSelect(asset.id, event.shiftKey)
                    }}>
                    {checked && <Check size={13} strokeWidth={3} aria-hidden="true" />}
                  </button>

                  {!selecting && (
                    <span className="gallery-tile-pill" data-visibility={asset.visibility}
                      aria-label={asset.visibility === 'public' ? '公开外链' : '仅私有'}>
                      {asset.visibility === 'public' ? <Globe size={11} aria-hidden="true" /> : <Lock size={11} aria-hidden="true" />}
                      {!compactGrid && (asset.visibility === 'public' ? '公开' : '私有')}
                    </span>
                  )}

                  <button type="button" className="gallery-tile-hit"
                    aria-label={selecting ? `${checked ? '取消选中' : '选中'} ${asset.originalName}` : `预览 ${asset.originalName}`}
                    onClick={event => handleTileClick(event, asset)}>
                    {image ? (
                      <img loading="lazy" draggable={false} src={api.assetContentUrl(asset.id, 'thumb')} alt={asset.originalName} />
                    ) : (
                      <div className="gallery-file-tile">
                        <span className="gallery-file-tile-icon"><Icon size={compactGrid ? 24 : 30} aria-hidden="true" /></span>
                        <span className="gallery-file-tile-name" title={asset.originalName}>{asset.originalName}</span>
                        {!compactGrid && <span className="gallery-file-tile-meta">{formatBytes(asset.size)}</span>}
                      </div>
                    )}
                  </button>

                  {!selecting && image && !compactGrid && (
                    <div className="gallery-tile-scrim">
                      <span className="gallery-tile-caption" title={asset.originalName}>{asset.originalName}</span>
                      {url && (
                        <button type="button" className="gallery-quick-copy"
                          aria-label={`复制 ${asset.originalName} 公开外链`} title="复制外链"
                          onClick={event => {
                            event.stopPropagation()
                            void copy(url, '已复制公开外链')
                          }}>
                          <Link2 size={13} aria-hidden="true" />
                        </button>
                      )}
                    </div>
                  )}
                </div>
              </li>
            )
          })}
        </ul>
      )}

      {(offset > 0 || hasNextPage) && <nav className="item-actions" aria-label="图库分页">
        <button className="button" disabled={offset === 0} onClick={() => { setOffset(value => value - pageSize); exitSelection() }}>上一页</button>
        <button className="button" disabled={!hasNextPage} onClick={() => { setOffset(value => value + pageSize); exitSelection() }}>下一页</button>
      </nav>}

      {selecting && (
        <div className="gallery-album-bar" role="region" aria-label="相册批量操作栏">
          <div className="gallery-album-bar-left">
            <span className="gallery-album-count">
              {activeSelectedIds.length > 0 ? <>已选 <strong>{activeSelectedIds.length}</strong> 项</> : '轻点或长按滑选照片'}
            </span>
          </div>
          <div className="gallery-album-bar-actions">
            <button type="button" className="gallery-album-btn" disabled={busy !== null || items.length === 0}
              onClick={() => setSelectedIds(allSelected ? [] : items.map(item => item.id))}>
              {allSelected ? '取消全选' : '全选本页'}
            </button>
            <button type="button" className="gallery-album-btn danger"
              disabled={busy !== null || selectedAssets.length === 0}
              onClick={() => setConfirmDelete(selectedAssets)}>
              <Trash2 size={15} aria-hidden="true" />
              {busy === 'batch-delete' ? '删除中…' : selectedAssets.length > 0 ? `删除 (${selectedAssets.length})` : '删除'}
            </button>
            <button type="button" className="gallery-album-btn subtle" onClick={exitSelection}>完成</button>
          </div>
        </div>
      )}

      {previewAsset && (
        <GlancePreview
          id={previewAsset.id}
          name={previewAsset.originalName}
          mime={previewAsset.mime}
          size={previewAsset.size}
          indexLabel={`${previewIndex + 1} / ${items.length}`}
          disableNavigation={confirmDelete !== null || pendingDelete !== null}
          onPrev={previewIndex > 0 ? () => showPreview(items[previewIndex - 1]!.id) : undefined}
          onNext={previewIndex < items.length - 1 ? () => showPreview(items[previewIndex + 1]!.id) : undefined}
          onClose={() => showPreview(null)}
          footer={(
            <>
              <div className="gallery-lightbox-actions">
                <button type="button" className="button" disabled={busy !== null}
                  onClick={() => void changeAsset(previewAsset, false)}>
                  {previewAsset.visibility === 'public' ? <Lock size={14} aria-hidden="true" /> : <Globe size={14} aria-hidden="true" />}
                  {previewAsset.visibility === 'public' ? '设为私有' : '设为公开'}
                </button>
                {previewUrl && (
                  <>
                    <button type="button" className="button" onClick={() => void copy(previewUrl, '已复制公开外链', previewAsset.id)}>
                      <Link2 size={14} aria-hidden="true" />复制外链
                    </button>
                    <button type="button" className="button"
                      onClick={() => void copy(assetMarkdown(previewAsset.originalName, previewUrl, previewAsset.mime.startsWith('image/')), '已复制 Markdown', previewAsset.id)}>
                      <Copy size={14} aria-hidden="true" />Markdown
                    </button>
                    {previewRawUrl && (
                      <button type="button" className="button" onClick={() => void copy(previewRawUrl, '已复制原文件链接', previewAsset.id)}>
                        原文件链接
                      </button>
                    )}
                    <button type="button" className="button" disabled={busy !== null}
                      onClick={() => void changeAsset(previewAsset, true)}>
                      <RefreshCw size={14} aria-hidden="true" />更新外链
                    </button>
                  </>
                )}
              </div>
              <div className="gallery-lightbox-right">
                <a className="button" href={api.assetContentUrl(previewAsset.id, 'raw')} download={previewAsset.originalName}>
                  <Download size={14} aria-hidden="true" />下载
                </a>
                <button type="button" className="button danger" disabled={busy !== null}
                  onClick={() => setConfirmDelete([previewAsset])}>
                  <Trash2 size={14} aria-hidden="true" />删除
                </button>
              </div>
              {previewFeedback && <div className="gallery-lightbox-error error" role="alert">{previewFeedback}</div>}
            </>
          )}
        />
      )}

      <Dialog.Root open={confirmDelete !== null} onOpenChange={open => { if (!open && !busy) setConfirmDelete(null) }}>
        {confirmDelete && <Dialog.Portal>
          <Dialog.Overlay className="dialog-overlay gallery-delete-overlay" />
          <Dialog.Content className="dialog gallery-delete-dialog">
            <div className="gallery-delete-strip" aria-hidden="true">
              {confirmDelete.slice(0, 4).map(asset => {
                const isImg = asset.mime.startsWith('image/')
                const Icon = fileIcon(asset.mime)
                return (
                  <span className="gallery-delete-thumb" key={asset.id}>
                    {isImg ? <img src={api.assetContentUrl(asset.id, 'thumb')} alt="" /> : <Icon size={20} />}
                  </span>
                )
              })}
              {confirmDelete.length > 4 && (
                <span className="gallery-delete-more">+{confirmDelete.length - 4}</span>
              )}
            </div>
            <Dialog.Title>
              {confirmDelete.length === 1
                ? `删除「${confirmDelete[0]!.originalName}」？`
                : `删除选中的 ${confirmDelete.length} 个文件？`}
            </Dialog.Title>
            <Dialog.Description>
              删除后将从图库与外链永久移除（共 {formatBytes(confirmBytes)}）。若文件仍被笔记引用，将会单独提醒确认。
            </Dialog.Description>
            <div className="dialog-actions">
              <Dialog.Close asChild><button className="button" disabled={busy !== null}>取消</button></Dialog.Close>
              <button className="button danger" disabled={busy !== null}
                onClick={() => void removeAssets(confirmDelete, false)}>
                <Trash2 size={15} aria-hidden="true" />
                {busy ? '正在删除…' : confirmDelete.length === 1 ? '确认删除' : `删除 ${confirmDelete.length} 项`}
              </button>
            </div>
          </Dialog.Content>
        </Dialog.Portal>}
      </Dialog.Root>

      <Dialog.Root open={pendingDelete !== null} onOpenChange={open => { if (!open && !busy) setPendingDelete(null) }}>
        {pendingDelete && <Dialog.Portal>
          <Dialog.Overlay className="dialog-overlay gallery-delete-overlay" />
          <Dialog.Content className="dialog gallery-delete-dialog">
            <Dialog.Title>{pendingDelete.assets.length === 1 ? '文件仍在笔记中引用' : `${pendingDelete.assets.length} 个文件仍在引用中`}</Dialog.Title>
            <Dialog.Description>
              {pendingDelete.assets.length === 1
                ? `「${pendingDelete.assets[0]!.asset.originalName}」仍有 ${pendingDelete.assets[0]!.refCount} 处引用。强制删除后，对应笔记或中转站将无法加载此文件。`
                : `所选中有 ${pendingDelete.assets.length} 个文件仍被笔记、历史快照或中转站引用。强制删除后，这些位置将无法加载对应文件。`}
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
