import type { Notebook, NotebookViewport } from '@edgeless/shared'
import { useQueryClient } from '@tanstack/react-query'
import { useEffectEvent, useLayoutEffect, useRef } from 'react'
import { useEditor } from 'tldraw'
import type { Editor, TLPageId } from 'tldraw'
import { api } from '../../api'
import { notebookKey } from '../notebooks/queries'

const saveDelay = 1_200

function isValidViewport(viewport: NotebookViewport | null): viewport is NotebookViewport {
  return viewport !== null && Number.isFinite(viewport.x) && Number.isFinite(viewport.y)
    && Number.isFinite(viewport.z) && viewport.z > 0
}

const clampZoom = (z: number) => Math.max(0.02, Math.min(32, z))

export function hasMeaningfulViewportChange(previous: NotebookViewport, next: NotebookViewport) {
  return previous.pageId !== next.pageId || Math.abs(next.x - previous.x) > 1
    || Math.abs(next.y - previous.y) > 1 || Math.abs(clampZoom(next.z) - clampZoom(previous.z)) > 0.005
}

export function normalizeViewport(viewport: NotebookViewport): NotebookViewport {
  return { ...viewport, x: Math.round(viewport.x), y: Math.round(viewport.y), z: clampZoom(viewport.z) }
}

function readViewport(editor: Editor): NotebookViewport {
  const { x, y, z } = editor.getCamera()
  return { x, y, z, pageId: editor.getCurrentPageId() }
}

export function CanvasViewportSync({ notebookId, restoreGeneration, initialViewport }: {
  notebookId: string
  restoreGeneration: number
  initialViewport: NotebookViewport | null
}) {
  const editor = useEditor()
  const client = useQueryClient()
  const restoredEditor = useRef<Editor>(null)
  const lastSaved = useRef(initialViewport)
  const lastSent = useRef<NotebookViewport>(null)
  const getInitialViewport = useEffectEvent(() => initialViewport)

  // CanvasSession remounts this editor when the notebook or restore generation changes.
  useLayoutEffect(() => {
    if (restoredEditor.current !== editor) {
      restoredEditor.current = editor
      const viewport = getInitialViewport()
      if (isValidViewport(viewport)) {
        const pageId = viewport.pageId as TLPageId | undefined
        if (pageId && editor.getPage(pageId)?.typeName === 'page') editor.setCurrentPage(pageId)
        editor.setCamera({ x: viewport.x, y: viewport.y, z: viewport.z }, { immediate: true })
      }
      // The editor may clamp the restored zoom or keep its default page if the saved page is gone.
      lastSaved.current = readViewport(editor)
    }

    const key = notebookKey(notebookId)
    let observed = readViewport(editor)
    let timer: number | undefined

    function save(flushImmediately: boolean) {
      window.clearTimeout(timer)
      const baseline = lastSent.current ?? lastSaved.current
      const live = readViewport(editor)
      const changed = baseline && isValidViewport(live) && hasMeaningfulViewportChange(baseline, live)
      // A lifecycle flush also promotes an identical save that is queued behind a previous write.
      const current = changed ? live : flushImmediately ? lastSent.current : null
      if (!current) return
      const cached = client.getQueryData<Notebook>(key)
      if (cached && cached.restoreGeneration !== restoreGeneration) return

      const viewport = normalizeViewport(current)
      const submitted = { ...current }
      lastSent.current = submitted
      const write = api.updateNotebookViewport(notebookId, viewport, restoreGeneration, flushImmediately)
      if (changed && cached) client.setQueryData<Notebook>(key, { ...cached, viewport })
      void write.then(saved => {
        if (lastSent.current !== submitted) return
        lastSent.current = null
        if (saved) lastSaved.current = current
      })
    }

    const unlisten = editor.store.listen(() => {
      const next = readViewport(editor)
      if (next.x === observed.x && next.y === observed.y && next.z === observed.z && next.pageId === observed.pageId) return
      observed = next
      window.clearTimeout(timer)
      timer = window.setTimeout(() => save(false), saveDelay)
    }, { scope: 'session' })

    const flush = () => save(true)
    const onVisibilityChange = () => {
      if (document.visibilityState === 'hidden') flush()
    }
    const onOnline = () => save(false)
    document.addEventListener('visibilitychange', onVisibilityChange)
    window.addEventListener('pagehide', flush)
    window.addEventListener('online', onOnline)
    return () => {
      unlisten()
      document.removeEventListener('visibilitychange', onVisibilityChange)
      window.removeEventListener('pagehide', flush)
      window.removeEventListener('online', onOnline)
      flush()
    }
  }, [client, editor, notebookId, restoreGeneration])

  return null
}
