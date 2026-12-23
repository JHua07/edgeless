import type { Asset } from '@edgeless/shared'
import { Children, isValidElement } from 'react'
import type { ReactElement, ReactNode } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { api, HttpError } from '../../api'

const hooks = vi.hoisted(() => ({
  nextSlot: null as null | ((init: () => unknown) => [unknown, (value: unknown) => void]),
  effects: [] as Array<() => void | (() => void)>,
  cleanups: [] as Array<() => void>,
}))

vi.mock('react', async importOriginal => ({
  ...await importOriginal<typeof import('react')>(),
  useState: (value: unknown) => hooks.nextSlot!(() => typeof value === 'function' ? (value as () => unknown)() : value),
  useRef: (value: unknown) => hooks.nextSlot!(() => ({ current: value }))[0],
  useEffect: (fn: () => void | (() => void)) => { hooks.effects.push(fn) },
  useLayoutEffect: () => {},
  useCallback: (callback: unknown) => callback,
}))

vi.mock('@radix-ui/react-dialog', () => ({
  Root: ({ open, children }: { open?: boolean; children?: ReactNode }) => (open ? children : null),
  Portal: ({ children }: { children?: ReactNode }) => children,
  Overlay: ({ children }: { children?: ReactNode }) => children ?? null,
  Content: ({ children }: { children?: ReactNode }) => children,
  Title: ({ children }: { children?: ReactNode }) => children,
  Description: ({ children }: { children?: ReactNode }) => children,
  Close: ({ children }: { children?: ReactNode }) => children,
}))

const queryState = vi.hoisted(() => ({
  items: [] as Asset[],
  invalidateQueries: vi.fn(async () => {}),
}))

vi.mock('@tanstack/react-query', () => ({
  useQueryClient: () => ({
    invalidateQueries: queryState.invalidateQueries,
    setQueryData: vi.fn(),
  }),
  useQuery: () => ({
    data: {
      items: queryState.items,
      stats: {
        totalCount: queryState.items.length,
        publicCount: queryState.items.filter(item => item.visibility === 'public').length,
        privateCount: queryState.items.filter(item => item.visibility === 'private').length,
        totalBytes: queryState.items.reduce((sum, item) => sum + item.size, 0),
      },
      publicImageOrigin: 'https://img.example.test',
    },
    isPending: false,
    isError: false,
    isFetching: false,
    refetch: vi.fn(),
  }),
}))

import { Gallery } from './gallery'

function makeAsset(id: string, name: string, overrides: Partial<Asset> = {}): Asset {
  return {
    id,
    sha256: `sha-${id}`,
    originalName: name,
    mime: 'image/png',
    size: 2048,
    width: 800,
    height: 600,
    storageKey: `assets/${id}.png`,
    previewKey: `preview/${id}.webp`,
    thumbKey: `thumb/${id}.webp`,
    visibility: 'public',
    publicSlug: `slug-${id}`,
    createdAt: 1700000000000,
    ...overrides,
  }
}

function createHarness() {
  const slots: unknown[] = []
  function flushCleanups() {
    while (hooks.cleanups.length) {
      const cleanup = hooks.cleanups.pop()
      cleanup?.()
    }
  }
  function render(): ReactNode {
    flushCleanups()
    hooks.effects = []
    let cursor = 0
    hooks.nextSlot = init => {
      const index = cursor++
      if (!(index in slots)) slots[index] = init()
      const set = (next: unknown) => {
        slots[index] = typeof next === 'function' ? (next as (prev: unknown) => unknown)(slots[index]) : next
      }
      return [slots[index], set]
    }
    const expand = (node: ReactNode): ReactNode => {
      if (!isValidElement(node)) return Array.isArray(node) ? node.map(expand) : node
      if (typeof node.type === 'function') {
        return expand((node.type as (props: Record<string, unknown>) => ReactNode)(node.props as Record<string, unknown>))
      }
      const props = node.props as { children?: ReactNode }
      return { ...node, props: { ...props, children: Children.map(props.children, expand) } }
    }
    const tree = expand(Gallery())
    for (const effect of hooks.effects) {
      const cleanup = effect()
      if (typeof cleanup === 'function') hooks.cleanups.push(cleanup)
    }
    return tree
  }
  return { render, cleanup: flushCleanups }
}

function findAll(node: ReactNode, predicate: (el: ReactElement<Record<string, unknown>>) => boolean): ReactElement<Record<string, unknown>>[] {
  const results: ReactElement<Record<string, unknown>>[] = []
  const visit = (item: ReactNode) => {
    if (!item || typeof item !== 'object') return
    if (Array.isArray(item)) { item.forEach(visit); return }
    if (!isValidElement(item)) return
    const el = item as ReactElement<Record<string, unknown>>
    if (predicate(el)) results.push(el)
    visit(el.props.children as ReactNode)
  }
  visit(node)
  return results
}

function textContent(node: ReactNode): string {
  if (typeof node === 'string' || typeof node === 'number') return String(node)
  if (Array.isArray(node)) return node.map(textContent).join('')
  if (isValidElement(node)) return textContent((node.props as { children?: ReactNode }).children)
  return ''
}

async function flushAsync() {
  for (let i = 0; i < 12; i++) await Promise.resolve()
}

describe('Gallery album interactions', () => {
  const listeners = new Map<string, Set<(event: unknown) => void>>()

  beforeEach(() => {
    vi.restoreAllMocks()
    queryState.invalidateQueries.mockClear()
    listeners.clear()
    vi.stubGlobal('window', {
      innerWidth: 1280,
      addEventListener: (type: string, fn: (event: unknown) => void) => {
        if (!listeners.has(type)) listeners.set(type, new Set())
        listeners.get(type)!.add(fn)
      },
      removeEventListener: (type: string, fn: (event: unknown) => void) => {
        listeners.get(type)?.delete(fn)
      },
    })
  })

  afterEach(() => {
    vi.useRealTimers()
    vi.unstubAllGlobals()
  })

  it('supports Shift-click range selection, Delete key confirmation, and 409 in-use force delete', async () => {
    queryState.items = [
      makeAsset('a1', 'sunset.png'),
      makeAsset('a2', 'forest.png'),
      makeAsset('a3', 'ocean.png'),
    ]
    const deleteSpy = vi.spyOn(api, 'deleteAsset').mockImplementation(async (id: string, force?: boolean) => {
      if (id === 'a2' && !force) {
        throw new HttpError(409, { code: 'ASSET_IN_USE', message: 'in use', details: { refCount: 2 } })
      }
      queryState.items = queryState.items.filter(item => item.id !== id)
      return new Response(null, { status: 204 })
    })

    const harness = createHarness()
    try {
      let tree = harness.render()
      // Hover checkbox on sunset.png enters selection mode directly.
      const check1 = findAll(tree, el => el.props['aria-label'] === '选中 sunset.png')[0]!
      ;(check1.props.onClick as (event: { stopPropagation: () => void; shiftKey: boolean }) => void)({ stopPropagation: () => {}, shiftKey: false })
      tree = harness.render()
      expect(findAll(tree, el => el.props['aria-label'] === '相册批量操作栏')).toHaveLength(1)
      expect(textContent(tree)).toContain('删除 (1)')

      // Shift-click on ocean.png selects the contiguous range a1..a3.
      const check3 = findAll(tree, el => el.props['aria-label'] === '选中 ocean.png')[0]!
      ;(check3.props.onClick as (event: { stopPropagation: () => void; shiftKey: boolean }) => void)({ stopPropagation: () => {}, shiftKey: true })
      tree = harness.render()
      expect(textContent(tree)).toContain('删除 (3)')
      for (const listener of listeners.get('keydown') ?? []) {
        listener({ key: 'Escape', target: null, defaultPrevented: true, preventDefault: vi.fn() })
      }
      expect(textContent(harness.render())).toContain('删除 (3)')

      // Press Delete key to open album delete confirmation dialog.
      for (const listener of listeners.get('keydown') ?? []) {
        listener({ key: 'Delete', target: null, preventDefault: vi.fn() })
      }
      tree = harness.render()
      expect(textContent(tree)).toContain('删除选中的 3 个文件？')

      // Confirm deletion; a1 and a3 delete cleanly, a2 opens the in-use force delete confirmation.
      const confirmBtn = findAll(tree, el => el.type === 'button' && textContent(el).includes('删除 3 项'))[0]!
      ;(confirmBtn.props.onClick as () => void)()
      await flushAsync()
      tree = harness.render()
      expect(deleteSpy).toHaveBeenCalledWith('a1', false)
      expect(deleteSpy).toHaveBeenCalledWith('a2', false)
      expect(deleteSpy).toHaveBeenCalledWith('a3', false)
      expect(textContent(tree)).toContain('文件仍在笔记中引用')

      // Force delete a2.
      const forceBtn = findAll(tree, el => el.type === 'button' && textContent(el).includes('强制删除'))[0]!
      ;(forceBtn.props.onClick as () => void)()
      await flushAsync()
      tree = harness.render()
      expect(deleteSpy).toHaveBeenCalledWith('a2', true)
      expect(queryState.items).toHaveLength(0)
    } finally {
      harness.cleanup()
    }
  })

  it('opens album Lightbox with prev/next stepping and direct delete advancing to the next photo', async () => {
    queryState.items = [
      makeAsset('a1', 'first.png'),
      makeAsset('a2', 'second.png'),
    ]
    const deleteSpy = vi.spyOn(api, 'deleteAsset').mockImplementation(async (id: string) => {
      queryState.items = queryState.items.filter(item => item.id !== id)
      return new Response(null, { status: 204 })
    })

    const harness = createHarness()
    try {
      let tree = harness.render()
      const hit1 = findAll(tree, el => el.props['aria-label'] === '预览 first.png')[0]!
      ;(hit1.props.onClick as (event: { shiftKey: boolean }) => void)({ shiftKey: false })
      tree = harness.render()
      expect(textContent(tree)).toContain('1 / 2')
      expect(textContent(tree)).toContain('first.png')

      // Step to next photo via Lightbox next button.
      const nextBtn = findAll(tree, el => el.props['aria-label'] === '下一张')[0]!
      ;(nextBtn.props.onClick as () => void)()
      tree = harness.render()
      expect(textContent(tree)).toContain('2 / 2')
      expect(textContent(tree)).toContain('second.png')

      // Step back to first photo and trigger direct delete from the Lightbox footer.
      const prevBtn = findAll(tree, el => el.props['aria-label'] === '上一张')[0]!
      ;(prevBtn.props.onClick as () => void)()
      tree = harness.render()

      const lightboxDelete = findAll(tree, el => el.type === 'button' && textContent(el).trim() === '删除')[0]!
      ;(lightboxDelete.props.onClick as () => void)()
      tree = harness.render()
      expect(textContent(tree)).toContain('删除「first.png」？')

      const confirmBtn = findAll(tree, el => el.type === 'button' && textContent(el).includes('确认删除'))[0]!
      ;(confirmBtn.props.onClick as () => void)()
      await flushAsync()
      tree = harness.render()
      expect(deleteSpy).toHaveBeenCalledWith('a1', false)
      // Lightbox remains open showing the next remaining item.
      expect(textContent(tree)).toContain('1 / 1')
      expect(textContent(tree)).toContain('second.png')
    } finally {
      harness.cleanup()
    }
  })

  it('activates selection on touch long-press and selects contiguous range on finger swipe', () => {
    vi.useFakeTimers()
    queryState.items = [
      makeAsset('a1', 'one.png'),
      makeAsset('a2', 'two.png'),
      makeAsset('a3', 'three.png'),
    ]
    const fakeTile3 = { dataset: { assetId: 'a3' }, closest: () => ({ dataset: { assetId: 'a3' } }) }
    vi.stubGlobal('Element', Object)
    vi.stubGlobal('document', { elementFromPoint: vi.fn(() => fakeTile3) })

    const harness = createHarness()
    try {
      let tree = harness.render()
      const tile1 = findAll(tree, el => el.props['data-asset-id'] === 'a1')[0]!
      const grid = findAll(tree, el => el.props.className === 'gallery-grid')[0]!

      ;(tile1.props.onPointerDown as (event: unknown) => void)({
        pointerId: 7, pointerType: 'touch', clientX: 20, clientY: 20, button: 0,
        target: { closest: () => null },
      })
      vi.advanceTimersByTime(420)
      tree = harness.render()
      expect(findAll(tree, el => el.props['aria-label'] === '相册批量操作栏')).toHaveLength(1)
      expect(textContent(tree)).toContain('删除 (1)')

      // Drag finger onto tile3 to select the full range a1..a3.
      ;(grid.props.onPointerMove as (event: unknown) => void)({
        pointerId: 7, pointerType: 'touch', clientX: 220, clientY: 20,
      })
      tree = harness.render()
      expect(textContent(tree)).toContain('删除 (3)')

      for (const finish of listeners.get('pointerup') ?? []) finish({ type: 'pointerup', pointerId: 7 })
      // Synthetic click right after long-press must be suppressed instead of opening preview.
      const hit1 = findAll(tree, el => el.props['aria-label'] === '取消选中 one.png' && el.props.className === 'gallery-tile-hit')[0]!
      ;(hit1.props.onClick as (event: { detail: number; shiftKey: boolean }) => void)({ detail: 1, shiftKey: false })
      tree = harness.render()
      expect(textContent(tree)).not.toContain('1 / 3')
      expect(textContent(tree)).toContain('删除 (3)')
      expect(findAll(tree, el => el.props['data-swiping'] === 'true')).toHaveLength(0)
    } finally {
      harness.cleanup()
    }
  })

  it('holds navigation under confirmation and accepts only one delayed delete', async () => {
    queryState.items = [makeAsset('a1', 'one.png'), makeAsset('a2', 'two.png')]
    let finish!: (response: Response) => void
    const removal = new Promise<Response>(resolve => { finish = resolve })
    const remove = vi.spyOn(api, 'deleteAsset').mockReturnValue(removal)
    const harness = createHarness()
    const click = (tree: ReactNode, predicate: (el: ReactElement<Record<string, unknown>>) => boolean) =>
      (findAll(tree, predicate)[0]!.props.onClick as (event: object) => void)
    try {
      click(harness.render(), el => el.props['aria-label'] === '预览 one.png')({ detail: 1 })
      click(harness.render(), el => el.type === 'button' && textContent(el).trim() === '删除')({})
      const tree = harness.render()
      expect(findAll(tree, el => el.props['aria-label'] === '下一张')).toHaveLength(0)
      const approve = click(tree, el => el.type === 'button' && textContent(el).includes('确认删除'))
      approve({})
      approve({})
      expect(remove).toHaveBeenCalledExactlyOnceWith('a1', false)
      finish(new Response(null, { status: 204 }))
      await flushAsync()
    } finally {
      harness.cleanup()
    }
  })

  it('keeps a failed gallery edit visible inside the preview', async () => {
    queryState.items = [makeAsset('a1', 'one.png')]
    const update = vi.spyOn(api, 'updateAsset').mockRejectedValue(new Error('QA failure'))
    const harness = createHarness()
    try {
      const tile = findAll(harness.render(), el => el.props['aria-label'] === '预览 one.png')[0]!
      ;(tile.props.onClick as (event: object) => void)({ detail: 1 })
      const change = findAll(harness.render(), el => el.type === 'button' && textContent(el).trim() === '设为私有')[0]!
      ;(change.props.onClick as () => void)()
      await flushAsync()
      expect(update).toHaveBeenCalledExactlyOnceWith('a1', { visibility: 'private' })
      const footer = findAll(harness.render(), el => el.props.className === 'glance-footer')[0]!
      expect(textContent(footer)).toContain('更新文件失败，请重试。')
    } finally {
      harness.cleanup()
    }
  })

  it('cycles across 5 discrete grid zoom levels including 4 and 5 columns per row on mobile', () => {
    queryState.items = [makeAsset('a1', 'one.png'), makeAsset('a2', 'two.png')]
    const harness = createHarness()
    try {
      let tree = harness.render()
      const readCols = (current: ReactNode) => {
        const grid = findAll(current, el => el.props.className === 'gallery-grid')[0]!
        const style = grid.props.style as Record<string, string>
        return {
          mobile: Number(style['--gallery-cols-mobile']),
          tablet: Number(style['--gallery-cols-tablet']),
          desktop: Number(style['--gallery-cols-desktop']),
        }
      }
      // Default level 2: mobile 3, tablet 4, desktop 5.
      expect(readCols(tree)).toEqual({ mobile: 3, tablet: 4, desktop: 5 })

      // Zoom out once -> 4 per row on mobile, 6 on desktop.
      ;(findAll(tree, el => el.props['aria-label'] === '缩小图库缩略图')[0]!.props.onClick as () => void)()
      tree = harness.render()
      expect(readCols(tree)).toEqual({ mobile: 4, tablet: 5, desktop: 6 })

      // Zoom out once more -> 5 per row on mobile, 8 on desktop.
      ;(findAll(tree, el => el.props['aria-label'] === '缩小图库缩略图')[0]!.props.onClick as () => void)()
      tree = harness.render()
      expect(readCols(tree)).toEqual({ mobile: 5, tablet: 6, desktop: 8 })

      // Zoom in all the way to level 4 -> 1 per row on mobile, 3 on desktop.
      const slider = findAll(tree, el => el.props['aria-label'] === '图库缩略图大小')[0]!
      ;(slider.props.onChange as (event: { target: { value: string } }) => void)({ target: { value: '4' } })
      tree = harness.render()
      expect(readCols(tree)).toEqual({ mobile: 1, tablet: 2, desktop: 3 })
    } finally {
      harness.cleanup()
    }
  })
})
