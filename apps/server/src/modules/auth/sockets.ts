import type { WebSocket } from '@fastify/websocket'
import type { Db } from '../../db/index.js'

export class SessionSockets {
  private readonly sessions = new Map<string, Map<WebSocket, () => void>>()

  constructor(private readonly db: Db) {}

  private expiresAt(id: string) {
    return this.db.$client.prepare('SELECT expires_at FROM sessions WHERE id = ?')
      .pluck().get(id) as number | undefined
  }

  disconnectAuthSession(id: string) {
    const sockets = this.sessions.get(id)
    if (!sockets) return
    this.sessions.delete(id)
    for (const [socket, disconnect] of sockets) {
      socket.close(4001, 'session_revoked')
      disconnect()
    }
  }

  pruneInvalidAuthSessions() {
    for (const id of this.sessions.keys()) {
      if ((this.expiresAt(id) ?? 0) <= Date.now()) this.disconnectAuthSession(id)
    }
  }

  track(id: string, socket: WebSocket, disconnect: () => void) {
    // Re-read on the deadline to honor renewals. A 30-day session exceeds Node's timer limit.
    let timer: NodeJS.Timeout
    const checkExpiry = () => {
      const remaining = (this.expiresAt(id) ?? 0) - Date.now()
      if (remaining <= 0) {
        this.disconnectAuthSession(id)
        return false
      }
      timer = setTimeout(checkExpiry, Math.min(remaining, 2_147_483_647)).unref()
      return true
    }
    const sockets = this.sessions.get(id) ?? new Map<WebSocket, () => void>()
    this.sessions.set(id, sockets)
    sockets.set(socket, disconnect)
    socket.once('close', () => {
      clearTimeout(timer)
      sockets.delete(socket)
      if (!sockets.size && this.sessions.get(id) === sockets) this.sessions.delete(id)
    })
    return checkExpiry()
  }
}
