import type { Notebook, NotebookViewport } from '@edgeless/shared'
import { useQueryClient } from '@tanstack/react-query'
import { useEffectEvent, useLayoutEffect, useRef } from 'react'
import { useEditor } from 'tldraw'
import type { Editor, TLPageId } from 'tldraw'
import { api, HttpError } from '../../api'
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

export function createViewportSaver(initial: NotebookViewport, write: (viewport: NotebookViewport, flush: boolean) => Promise<boolean>,
  onStaleGeneration: () => void) {
  let lastSaved = initial
  let dirty: NotebookViewport | undefined
  let inFlight: Promise<boolean> | undefined
  let blocked = false
  return (live: NotebookViewport, flush: boolean) => {
    if (blocked) return
    const changed = isValidViewport(live) && hasMeaningfulViewportChange(dirty ?? lastSaved, live)
    if (changed) dirty = live
    if (!dirty || (inFlight && !changed && !flush)) return
    const submitted = dirty
    const current = write(normalizeViewport(submitted), flush)
    inFlight = current
    void current.then(saved => {
      if (inFlight !== current) return
      inFlight = undefined
      if (saved) {
        lastSaved = submitted
        dirty = undefined
      }
    }, error => {
      if (error instanceof HttpError && (error.status === 409 || error.status === 401)) {
        if (blocked) return
        blocked = true
        dirty = undefined
        if (error.status === 409) onStaleGeneration()
      }
      if (inFlight === current) inFlight = undefined
    })
  }
}

export function CanvasViewportSync({ notebookId, restoreGeneration, initialViewport, initialViewportSeq }: {
  notebookId: string
  restoreGeneration: number
  initialViewport: NotebookViewport | null
  initialViewportSeq: number
}) {
  const editor = useEditor()
  const client = useQueryClient()
  const restoredEditor = useRef<Editor>(null)
  const getInitialViewport = useEffectEvent(() => initialViewport)
  const getInitialSeq = useEffectEvent(() => initialViewportSeq)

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
    }

    const key = notebookKey(notebookId)
    let observed = readViewport(editor)
    let timer: number | undefined
    const saveViewport = createViewportSaver(observed, (viewport, flush) => {
      const cached = client.getQueryData<Notebook>(key)
      if (cached && cached.restoreGeneration !== restoreGeneration) return Promise.reject(new HttpError(409))
      return api.updateNotebookViewport(notebookId, viewport, restoreGeneration, flush,
        Math.max(getInitialSeq(), cached?.viewportSeq ?? 0))
    }, () => { void client.invalidateQueries({ queryKey: key, exact: true }) })
    function save(flush: boolean) {
      window.clearTimeout(timer)
      saveViewport(readViewport(editor), flush)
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
