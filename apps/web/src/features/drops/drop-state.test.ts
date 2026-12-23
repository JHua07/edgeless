import type { DropWithAsset } from '@edgeless/shared'
import { expect, it } from 'vitest'
import { emptyDrops, mergeDropEvent, needsDropReconciliation, replaceDropSnapshot } from './drop-state'

function textDrop(seq: number): DropWithAsset {
  return {
    seq, clientId: String(seq), kind: 'text', status: 'ready', textContent: `内容 ${seq}`,
    assetId: null, asset: null, fileName: null, fileSize: null, deviceLabel: '浏览器',
    pinned: false, createdAt: 100, deletedAt: null,
  }
}

it('按序号倒序插入，并原位更新相同序号而不重复', () => {
  const first = mergeDropEvent(emptyDrops, { type: 'drop.upsert', drop: textDrop(10) })
  const second = mergeDropEvent(first, { type: 'drop.upsert', drop: textDrop(7) })
  const update = { ...textDrop(7), pinned: true }
  expect(mergeDropEvent(second, { type: 'drop.upsert', drop: update }))
    .toEqual({ items: [textDrop(10), update], latestSeq: 10 })
  expect(second.items[1]?.pinned).toBe(false)
})

it('删除已存在的条目并记录有序游标，包括未曾收到的删除', () => {
  const first = mergeDropEvent(emptyDrops, { type: 'drop.upsert', drop: textDrop(4) })
  const removed = mergeDropEvent(first, { type: 'drop.deleted', seq: 4 })
  expect(removed).toEqual({ items: [], latestSeq: 4, deletedSeqs: [4] })
  const latest = mergeDropEvent(removed, { type: 'drop.deleted', seq: 12 })
  expect(mergeDropEvent(latest, { type: 'drop.upsert', drop: textDrop(5) }))
    .toEqual({ items: [textDrop(5)], latestSeq: 12, deletedSeqs: [4, 12] })
})

it('删除事件阻止迟到的 HTTP 更新和快照恢复已删除条目', () => {
  const deleted = mergeDropEvent(emptyDrops, { type: 'drop.deleted', seq: 4 })
  const lateDrop = textDrop(4)
  const refreshed = replaceDropSnapshot(deleted, { items: [textDrop(5), lateDrop], latestSeq: 5 })
  expect(refreshed.items).toEqual([textDrop(5)])
  expect(mergeDropEvent(refreshed, { type: 'drop.upsert', drop: lateDrop })).toBe(refreshed)
})

it('reconciles a missing sequence after its tombstone is evicted', () => {
  let state = emptyDrops
  for (let seq = 1; seq <= 2049; seq++) state = mergeDropEvent(state, { type: 'drop.deleted', seq })
  expect(state.deletedSeqs).toHaveLength(2048)
  expect(needsDropReconciliation(state, 1)).toBe(true)
  expect(needsDropReconciliation(state, 2049)).toBe(false)
  expect(needsDropReconciliation(state, 2050)).toBe(false)
  const older = replaceDropSnapshot(state, { items: [], latestSeq: 1 })
  expect(older.latestSeq).toBe(2049)
  expect(needsDropReconciliation(older, 2049)).toBe(false)
})
