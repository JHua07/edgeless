import { dropWsEventSchema } from '@edgeless/shared'
import type { DropWsEvent } from '@edgeless/shared'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { useCallback, useEffect, useRef, useState } from 'react'
import { api, HttpError, isUnauthorized, notifyUnauthorized } from '../../api'
import {
  dropFiltersKey, dropsKey, emptyDrops, focusedDropKey, mergeDropEvent, needsDropReconciliation, replaceDropSnapshot,
} from './drop-state'
import type { DropsState, FocusedDropState } from './drop-state'

const pageSize = 50

export function useDropsSync() {
  const client = useQueryClient()
  const { data = emptyDrops } = useQuery<DropsState>({
    queryKey: dropsKey, queryFn: ({ signal }) => api.drops({ limit: pageSize }, signal), enabled: false,
  })
  const [connection, setConnection] = useState<'connecting' | 'online' | 'offline'>('connecting')
  const [loading, setLoading] = useState(true)
  const [failed, setFailed] = useState(false)
  const [attempt, setAttempt] = useState(0)
  const pendingEvents = useRef<Map<number, DropWsEvent> | null>(null)
  const dropReads = useRef(new Map<number, AbortController>())
  const active = useRef(false)

  const applyEvent = useCallback((event: DropWsEvent) => {
    const seq = event.type === 'drop.upsert' ? event.drop.seq : event.seq
    dropReads.current.get(seq)?.abort()
    dropReads.current.delete(seq)
    if (client.getQueryData<DropsState>(dropsKey)?.deletedSeqs?.includes(seq)) return
    client.setQueryData<FocusedDropState>(focusedDropKey, state => state?.seq === seq ? {
      seq, drop: event.type === 'drop.upsert' && event.drop.deletedAt === null ? event.drop : null,
    } : state)
    client.setQueryData<DropsState>(dropsKey, state => {
      const merged = mergeDropEvent(state ?? emptyDrops, event)
      pendingEvents.current?.set(seq, event)
      return { ...merged, items: merged.items.slice(0, pageSize) }
    })
    void client.invalidateQueries({ queryKey: dropFiltersKey })
  }, [client])

  const reconcileDrop = useCallback(async (seq: number) => {
    if (!active.current) return
    const reads = dropReads.current
    reads.get(seq)?.abort()
    const controller = new AbortController()
    reads.set(seq, controller)
    try {
      const drop = await api.drop(seq, controller.signal)
      if (!controller.signal.aborted) applyEvent({ type: 'drop.upsert', drop })
    } catch (error) {
      if (controller.signal.aborted) return
      if (error instanceof HttpError && error.status === 404) applyEvent({ type: 'drop.deleted', seq })
      else void client.invalidateQueries({ queryKey: dropFiltersKey })
    } finally {
      if (reads.get(seq) === controller) reads.delete(seq)
    }
  }, [applyEvent, client])

  useEffect(() => {
    active.current = true
    let socket: WebSocket | undefined
    let request: AbortController | undefined
    let reconnectTimer: number | undefined
    let retryTimer: number | undefined
    let delay = 500
    let disposed = false
    const url = new URL('/ws/drops', window.location.href)
    url.protocol = url.protocol === 'https:' ? 'wss:' : 'ws:'

    async function synchronize() {
      request?.abort()
      window.clearTimeout(retryTimer)
      const controller = new AbortController()
      request = controller
      const { signal } = controller
      const events = new Map<number, DropWsEvent>()
      pendingEvents.current = events
      try {
        const snapshot = await api.drops({ limit: pageSize }, signal)
        if (signal.aborted) return
        client.setQueryData<DropsState>(dropsKey, state => {
          let next = replaceDropSnapshot(state ?? emptyDrops, snapshot)
          for (const event of events.values()) next = mergeDropEvent(next, event)
          return { ...next, items: next.items.slice(0, pageSize) }
        })
        void client.invalidateQueries({ queryKey: dropFiltersKey })
        setFailed(false)
      } catch (error) {
        if (signal.aborted || isUnauthorized(error)) return
        setFailed(true)
        retryTimer = window.setTimeout(() => void synchronize(), 3000)
      } finally {
        if (request === controller && !signal.aborted) {
          pendingEvents.current = null
          setLoading(false)
        }
      }
    }

    function connect() {
      if (disposed) return
      socket = new WebSocket(url)
      socket.onopen = () => {
        delay = 500
        setConnection('online')
        void synchronize()
      }
      socket.onmessage = event => {
        try {
          const result = dropWsEventSchema.safeParse(JSON.parse(event.data))
          if (!result.success) return
          const update = result.data
          const current = client.getQueryData<DropsState>(dropsKey) ?? emptyDrops
          if (update.type === 'drop.upsert' && needsDropReconciliation(current, update.drop.seq)) {
            // An old unknown sequence may be outside the page or beyond the tombstone limit.
            void reconcileDrop(update.drop.seq)
          } else applyEvent(update)
        } catch {
          // A malformed message cannot replace the current feed.
        }
      }
      socket.onclose = event => {
        if (disposed) return
        setConnection('offline')
        if (event.code === 4001) {
          active.current = false
          request?.abort()
          window.clearTimeout(retryTimer)
          notifyUnauthorized()
          return
        }
        reconnectTimer = window.setTimeout(connect, delay)
        delay = Math.min(delay * 2, 15_000)
      }
    }

    void synchronize()
    connect()
    return () => {
      active.current = false
      for (const read of dropReads.current.values()) read.abort()
      dropReads.current.clear()
      disposed = true
      request?.abort()
      pendingEvents.current = null
      window.clearTimeout(reconnectTimer)
      window.clearTimeout(retryTimer)
      if (socket) {
        socket.onopen = socket.onmessage = socket.onclose = null
        socket.close()
      }
    }
  }, [applyEvent, attempt, client, reconcileDrop])

  return { items: data.items, deletedSeqs: data.deletedSeqs, applyEvent, reconcileDrop, connection, loading, failed, retry: () => setAttempt(value => value + 1) }
}
