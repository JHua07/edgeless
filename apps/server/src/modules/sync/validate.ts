import type { RoomSnapshot, TLSocketRoom } from '@tldraw/sync-core'
import type { TLRecord } from '@tldraw/tlschema'
import type { createCanvasSchema } from './index.js'
import { readSnapshot } from './snapshot-assets.js'

const validClock = (n: number) => Number.isSafeInteger(n) && n >= 0

function validateRecords(snapshot: RoomSnapshot, schema: ReturnType<typeof createCanvasSchema>) {
  const rooted = new Set<string>()
  const parents = new Map<string, string>()
  const endpoints: string[] = []
  let hasDocument = false
  for (const { state } of snapshot.documents) {
    const record = state as TLRecord
    const type = schema.types[record.typeName]
    if (type.scope !== 'document') throw new Error('Unexpected record scope')
    type.validate(record)
    switch (record.typeName) {
      case 'document': hasDocument = true; break
      case 'page': rooted.add(record.id); break
      case 'shape': parents.set(record.id, record.parentId); break
      case 'binding': endpoints.push(record.fromId, record.toId); break
    }
  }
  if (!hasDocument || !rooted.size) throw new Error('Missing document or page')
  if (endpoints.some(id => !parents.has(id))) throw new Error('Missing binding endpoint')

  // Memoize complete paths so even a deeply nested group is checked in linear time.
  for (const start of parents.keys()) {
    if (rooted.has(start)) continue
    const path = new Set<string>()
    let id = start
    while (!rooted.has(id)) {
      const parent = parents.get(id)
      if (!parent || path.has(id)) throw new Error('Missing or cyclic shape parent')
      path.add(id)
      id = parent
    }
    for (const shape of path) rooted.add(shape)
  }
}

export function validatedRoom(bytes: Buffer, schema: ReturnType<typeof createCanvasSchema>,
  create: (snapshot: RoomSnapshot) => TLSocketRoom<TLRecord>) {
  const snapshot = readSnapshot(bytes)
  if (!snapshot?.documents.length) throw new Error('Empty room snapshot')
  const clocks = [snapshot.clock, snapshot.documentClock, snapshot.tombstoneHistoryStartsAtClock]
  const { tombstones, documents } = snapshot
  if (tombstones !== undefined && (!tombstones || typeof tombstones !== 'object' || Array.isArray(tombstones))) {
    throw new Error('Invalid tombstones')
  }
  if (clocks.some(n => n !== undefined && !validClock(n)) ||
      Object.values(tombstones ?? {}).some(n => !validClock(n)) ||
      documents.some(doc => !validClock(doc.lastChangedClock))) throw new Error('Invalid snapshot clock')
  if (new Set(documents.map(doc => doc.state.id)).size !== documents.length) throw new Error('Duplicate record')
  const room = create(snapshot)
  try {
    // Sync-core migrates records on load but does not validate each one.
    const migrated = room.getCurrentSnapshot()
    validateRecords(migrated, schema)
    return { room, snapshot: migrated }
  } catch (error) {
    room.close()
    throw error
  }
}
