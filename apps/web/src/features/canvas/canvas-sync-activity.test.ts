import { PageRecordType } from 'tldraw'
import type { RecordsDiff, TLRecord } from 'tldraw'
import { expect, it, vi } from 'vitest'
import { CanvasSyncActivity } from './canvas-sync-activity'

const page = PageRecordType.create({ name: '测试页', index: 'a1' as ReturnType<typeof PageRecordType.create>['index'] })
const edit: RecordsDiff<TLRecord> = { added: { [page.id]: page }, updated: {}, removed: {} }
const remove: RecordsDiff<TLRecord> = { added: {}, updated: {}, removed: { [page.id]: page } }

it('protects local edits immediately and only clears risk after a document acknowledgment', () => {
  const notify = vi.fn()
  const activity = new CanvasSyncActivity(notify)
  activity.received({ type: 'connect' })
  expect(notify).toHaveBeenLastCalledWith(false)
  activity.markLocalEdit(edit)
  expect(notify).toHaveBeenLastCalledWith(true)
  activity.sent({ type: 'push', clientClock: 1 })
  activity.received({ type: 'push_result', clientClock: 1 })
  expect(notify).toHaveBeenLastCalledWith(true)
  activity.record(edit)
  activity.sent({ type: 'push', clientClock: 2, diff: {} })
  expect(notify).toHaveBeenLastCalledWith(true)
  activity.received({ type: 'data', data: [{ type: 'push_result', clientClock: 2 }] })
  expect(notify).toHaveBeenLastCalledWith(false)
})

it('keeps unacknowledged edits across disconnection and clears them if room hydration confirms them', () => {
  const notify = vi.fn()
  const activity = new CanvasSyncActivity(notify)
  activity.received({ type: 'connect' })
  activity.record(edit)
  activity.sent({ type: 'push', clientClock: 1, diff: {} })
  activity.disconnected()
  activity.received({ type: 'connect', diff: {} })
  expect(notify).toHaveBeenLastCalledWith(true)
  activity.received({ type: 'connect', diff: { [page.id]: ['put', page] } })
  expect(notify).toHaveBeenLastCalledWith(false)
})

it('allows a local edit and its reversal to cancel before sync sends them', () => {
  const notify = vi.fn()
  const activity = new CanvasSyncActivity(notify)
  activity.received({ type: 'connect' })
  activity.markLocalEdit(edit)
  activity.markLocalEdit(remove)
  expect(notify).toHaveBeenLastCalledWith(false)
})
