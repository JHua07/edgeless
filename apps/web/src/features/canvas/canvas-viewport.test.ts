import { afterEach, expect, it, vi } from 'vitest'
import { api } from '../../api'
import { createViewportSaver, hasMeaningfulViewportChange, normalizeViewport } from './canvas-viewport'

const origin = { x: 0, y: 0, z: 1, pageId: 'page:one' }
afterEach(() => vi.unstubAllGlobals())

it('ignores changes within the pan and zoom tolerances', () => {
  expect(hasMeaningfulViewportChange(origin, { ...origin, x: 1, y: -1, z: 1.0049 })).toBe(false)
})

it.each([{ x: 1.01 }, { y: -1.01 }, { z: 0.9949 }, { pageId: 'page:two' }])(
  'detects a meaningful change in %j', change => {
    expect(hasMeaningfulViewportChange(origin, { ...origin, ...change })).toBe(true)
  },
)

it('rounds translations and clamps zoom while keeping the page id', () => {
  expect(normalizeViewport({ ...origin, x: -2.6, y: 12.6, z: 0.001 }))
    .toEqual({ ...origin, x: -3, y: 13, z: 0.02 })
  expect(normalizeViewport({ ...origin, z: 40 }).z).toBe(32)
  expect(normalizeViewport({ ...origin, z: 1.125 }).z).toBe(1.125)
  expect(hasMeaningfulViewportChange({ ...origin, z: 0.02 }, { ...origin, z: 0.001 })).toBe(false)
})

it('sends the generation and increasing sequence so a late write cannot replace the latest viewport', async () => {
  let resolveFirst!: (response: Response) => void
  const first = new Promise<Response>(resolve => { resolveFirst = resolve })
  const latest = { ...origin, x: 40 }
  let viewportSeq = 70
  let persisted = origin
  function apply(body: string) {
    const input = JSON.parse(body)
    if (input.viewportSeq > viewportSeq) {
      viewportSeq = input.viewportSeq
      persisted = input.viewport
    }
    return new Response(null, { status: 204 })
  }
  let finishOld = () => {}
  const fetch = vi.fn()
    .mockImplementationOnce((_url, request) => {
      finishOld = () => resolveFirst(apply(request.body))
      return first
    })
    .mockImplementation((_url, request) => Promise.resolve(apply(request.body)))
  vi.stubGlobal('fetch', fetch)
  const earlier = api.updateNotebookViewport('ordered', { ...origin, x: 10 }, 4, false, viewportSeq)
  await api.updateNotebookViewport('ordered', latest, 4, true, viewportSeq)
  finishOld()
  await earlier
  expect(fetch.mock.calls.map(([, request]) => JSON.parse(request.body))).toEqual([
    { viewport: { ...origin, x: 10 }, expectedGeneration: 4, viewportSeq: 71 },
    { viewport: latest, expectedGeneration: 4, viewportSeq: 72 },
  ])
  expect(persisted).toEqual(latest)
  await api.updateNotebookViewport('ordered', latest, 5, true, 10)
  expect(JSON.parse(fetch.mock.calls[2]![1].body)).toMatchObject({ expectedGeneration: 5, viewportSeq: 73 })
})

it('keeps a failed viewport dirty for a later flush and refetches once on a stale generation', async () => {
  const fetch = vi.fn()
    .mockRejectedValueOnce(new TypeError('offline'))
    .mockResolvedValueOnce(Response.json({ error: { code: 'STALE_GENERATION' } }, { status: 409 }))
  vi.stubGlobal('fetch', fetch)
  const refetch = vi.fn()
  const write = vi.fn((viewport, flush) => api.updateNotebookViewport('retrying', viewport, 2, flush, 100))
  const save = createViewportSaver(origin, write, refetch)
  const next = { ...origin, y: 88 }
  save(next, false)
  await write.mock.results[0]!.value
  expect(refetch).not.toHaveBeenCalled()
  save(next, true)
  await expect(write.mock.results[1]!.value).rejects.toMatchObject({ status: 409 })
  expect(refetch).toHaveBeenCalledTimes(1)
  save({ ...next, x: 35 }, true)
  expect(fetch).toHaveBeenCalledTimes(2)
  expect(fetch.mock.calls.map(([, request]) => JSON.parse(request.body))).toEqual([
    { viewport: next, expectedGeneration: 2, viewportSeq: 101 },
    { viewport: next, expectedGeneration: 2, viewportSeq: 102 },
  ])
})
