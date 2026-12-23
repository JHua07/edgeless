import type { DropListResponse, DropWithAsset, DropWsEvent } from '@edgeless/shared'

export type DropsState = DropListResponse & { deletedSeqs?: readonly number[] }

export const dropsKey = ['drops'] as const
export const dropFiltersKey = ['drop-filters'] as const
export const focusedDropKey = ['focused-drop'] as const
export type FocusedDropState = { seq: number; drop: DropWithAsset | null }
export const dropDragType = 'application/x-edgeless-drop'
export const emptyDrops: DropsState = { items: [], latestSeq: 0 }
const maxDeletedSeqs = 2048

export function mergeDropEvent(state: DropsState, event: DropWsEvent): DropsState {
  const seq = event.type === 'drop.upsert' ? event.drop.seq : event.seq
  if (state.deletedSeqs?.includes(seq)) return state
  const items = state.items.filter(item => item.seq !== seq)
  const latestSeq = Math.max(state.latestSeq, seq)
  if (event.type === 'drop.upsert' && event.drop.deletedAt === null) {
    items.push(event.drop)
    items.sort((left, right) => right.seq - left.seq)
    return { ...state, items, latestSeq }
  }
  const deletedSeqs = [...(state.deletedSeqs ?? []), seq].slice(-maxDeletedSeqs)
  return { items, latestSeq, deletedSeqs }
}

export function replaceDropSnapshot(state: DropsState, snapshot: DropListResponse): DropsState {
  return {
    ...state, latestSeq: Math.max(state.latestSeq, snapshot.latestSeq),
    items: snapshot.items.filter(item => !state.deletedSeqs?.includes(item.seq)),
  }
}

export function needsDropReconciliation(state: DropsState, seq: number) {
  return seq <= state.latestSeq && !state.deletedSeqs?.includes(seq) && !state.items.some(item => item.seq === seq)
}
