import * as sync from '@tldraw/sync'
import type { UseSyncConnectFn } from '@tldraw/sync'
import { isEqual, squashRecordDiffs } from 'tldraw'
import type { RecordsDiff, TLRecord } from 'tldraw'

type Socket = ReturnType<UseSyncConnectFn>
type Send = { type: string; clientClock?: number; diff?: unknown }
type Ack = { type: string; clientClock?: number }
type Receive = Ack & { data?: Ack[]; diff?: Record<string, [string, unknown?]>; hydrationType?: string }
// These runtime re-exports are omitted from the public type declarations of sync 5.7.
const { ClientWebSocketAdapter, getNetworkDiff } = sync as typeof sync & {
  ClientWebSocketAdapter: new (uri: () => Promise<string>) => Socket
  getNetworkDiff(diff: RecordsDiff<TLRecord>): object | null
}

// A connected WebSocket can still have local edits waiting to be sent or acknowledged.
export class CanvasSyncActivity {
  private unflushed?: RecordsDiff<TLRecord>
  private unsent?: RecordsDiff<TLRecord>
  private inFlight = new Map<number, RecordsDiff<TLRecord> | undefined>()
  private replay?: RecordsDiff<TLRecord>
  private connected = false

  constructor(private notify: (pending: boolean) => void) {}

  markLocalEdit(diff: RecordsDiff<TLRecord>) {
    const combined = this.combine(this.unflushed, diff)!
    this.unflushed = getNetworkDiff(combined) ? combined : undefined
    this.publish()
  }

  record(diff: RecordsDiff<TLRecord>) {
    this.unflushed = undefined
    this.unsent = this.unsent ? squashRecordDiffs([this.unsent, diff]) : diff
    if (!getNetworkDiff(this.unsent)) this.unsent = undefined
    this.publish()
  }

  sent(message: Send) {
    if (message.type !== 'push' || !message.diff || message.clientClock === undefined) return
    this.inFlight.set(message.clientClock, this.combine(this.replay, this.unsent))
    this.unsent = undefined
    this.replay = undefined
    this.publish()
  }

  received(message: Receive) {
    if (message.type === 'connect') {
      this.connected = true
      // Hydration may already contain the edits when a connection lost its last acknowledgment.
      const pending = this.combine(this.replay, this.unsent)
      if (pending && message.diff && this.isHydrated(pending, message.diff, message.hydrationType === 'wipe_all')) {
        this.replay = undefined
        this.unsent = undefined
      }
    }
    for (const event of message.type === 'data' ? message.data ?? [] : [message]) {
      if (event.type === 'push_result' && event.clientClock !== undefined) this.inFlight.delete(event.clientClock)
    }
    this.publish()
  }

  disconnected() {
    this.connected = false
    for (const diff of this.inFlight.values()) this.replay = this.combine(this.replay, diff)
    this.inFlight.clear()
    this.publish()
  }

  private combine(first?: RecordsDiff<TLRecord>, second?: RecordsDiff<TLRecord>) {
    return first && second ? squashRecordDiffs([first, second]) : first ?? second
  }

  private isHydrated(diff: RecordsDiff<TLRecord>, server: NonNullable<Receive['diff']>, full: boolean) {
    const matches = (record: TLRecord) => {
      const op = server[record.id]
      return op?.[0] === 'put' && isEqual(op[1], record)
    }
    return Object.values(diff.added).every(matches) && Object.values(diff.updated).every(([, after]) => matches(after))
      && Object.keys(diff.removed).every(id => server[id]?.[0] === 'remove' || (full && !server[id]))
  }

  private publish() {
    this.notify(!this.connected || Boolean(this.unflushed || this.unsent || this.replay) || this.inFlight.size > 0)
  }
}

export class CanvasSyncSocket extends ClientWebSocketAdapter {
  constructor(uri: () => Promise<string>, private activity: CanvasSyncActivity) {
    super(uri)
    this.onReceiveMessage(message => activity.received(message as Receive))
    this.onStatusChange(({ status }) => { if (status !== 'online') activity.disconnected() })
  }

  override sendMessage(message: Send) {
    super.sendMessage(message)
    this.activity.sent(message)
  }
}
