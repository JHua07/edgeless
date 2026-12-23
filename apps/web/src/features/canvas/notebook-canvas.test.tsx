import { renderToStaticMarkup } from 'react-dom/server'
import type { TLComponents } from 'tldraw'
import { expect, it, vi } from 'vitest'
import { NotebookCanvasBackground } from './canvas-background'
import { ReadonlyPageMenu } from './canvas-interaction-mode'
import { CanvasBottomLeftNavigation } from './canvas-navigation'
import { DraggableCanvasToolbar, DraggableStylePanel } from './draggable-canvas-chrome'
import NotebookCanvas from './notebook-canvas'

const renderTldraw = vi.hoisted(() => vi.fn((_props: { components: TLComponents }) => null))
vi.mock('tldraw', async importOriginal => ({
  ...await importOriginal<typeof import('tldraw')>(),
  Tldraw: renderTldraw,
}))
vi.mock('@tldraw/sync', async importOriginal => ({
  ...await importOriginal<typeof import('@tldraw/sync')>(),
  useSync: () => ({ status: 'synced-remote', connectionStatus: 'online', store: {} }),
}))
vi.mock('@tanstack/react-query', async importOriginal => ({
  ...await importOriginal<typeof import('@tanstack/react-query')>(),
  useQueryClient: () => ({}),
}))

function components(mobile: boolean, readOnly: boolean) {
  renderToStaticMarkup(<NotebookCanvas notebookId="one" title="笔记本" restoreGeneration={0}
    initialViewport={null} initialViewportSeq={0} canvasBackground="plain" mobile={mobile} readOnly={readOnly}
    pagesTarget={null} historyTarget={null} actionsTarget={null} zoomTarget={null}
    commandTarget={null} pdfTarget={null} transferTarget={null}
    onSyncStatusChange={vi.fn()} onUnsyncedRiskChange={vi.fn()} onExportReady={vi.fn()}
    onInsertChange={vi.fn()} onEditingCheckChange={vi.fn()} onDropSent={vi.fn()} />)
  return renderTldraw.mock.lastCall![0].components
}

it.each([false, true])('removes the complete desktop menu panel and standalone style panel (readOnly=%s)', readOnly => {
  expect(components(false, readOnly)).toMatchObject({
    MenuPanel: null, MainMenu: null, PageMenu: null, QuickActions: null, ActionsMenu: null,
    Toolbar: readOnly ? null : DraggableCanvasToolbar, StylePanel: null, TopPanel: null,
    Background: NotebookCanvasBackground, Grid: null, NavigationPanel: CanvasBottomLeftNavigation,
  })
})

it('keeps native editing controls, mobile style panel, and the readonly page menu on mobile', () => {
  const editing = components(true, false)
  for (const key of ['MenuPanel', 'MainMenu', 'PageMenu', 'QuickActions', 'ActionsMenu']) {
    expect(editing).not.toHaveProperty(key)
  }
  expect(editing.StylePanel).toBe(DraggableStylePanel)
  const reading = components(true, true)
  expect(reading).not.toHaveProperty('MenuPanel')
  expect(reading).toMatchObject({ PageMenu: ReadonlyPageMenu, Toolbar: null })
})
