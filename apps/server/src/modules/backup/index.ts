import { randomUUID } from 'node:crypto'
import { mkdir, readdir, rename, rm, stat } from 'node:fs/promises'
import { join } from 'node:path'
import { finished } from 'node:stream/promises'
import type { FastifyInstance } from 'fastify'
import type { BackupItem, BackupStatus } from '@edgeless/shared'
import { requireSession } from '../auth/guards.js'
import { fail } from '../../errors.js'
import { removeAsset, retryBlobDeletions } from '../assets/remove.js'
import { downloadArchive } from './archive.js'

const day = 86_400_000
const stamp = (time = Date.now()) => new Date(time).toISOString().slice(0, 19).replace(/[-:]/g, '').replace('T', '-')

async function list(directory: string) {
  await mkdir(directory, { recursive: true })
  const files = await readdir(directory, { withFileTypes: true })
  const items = await Promise.all(files.filter(file => file.isFile() && /^edgeless-\d{8}-\d{6}\.sqlite$/.test(file.name))
    .map(async ({ name }) => {
      const info = await stat(join(directory, name))
      return { name, size: info.size, createdAt: Math.floor(info.mtimeMs) }
    }))
  return items.sort((a, b) => b.createdAt - a.createdAt || b.name.localeCompare(a.name))
}

async function snapshot(app: FastifyInstance, directory: string): Promise<BackupItem> {
  const files = await list(directory)
  let timestamp = Date.now()
  let name = 'edgeless-' + stamp(timestamp) + '.sqlite'
  while (files.some(file => file.name === name)) name = 'edgeless-' + stamp(timestamp += 1000) + '.sqlite'
  const temp = join(directory, '.' + randomUUID())
  try {
    await app.db.$client.backup(temp)
    const info = await stat(temp)
    await rename(temp, join(directory, name))
    for (const file of files.slice(29)) await rm(join(directory, file.name))
    return { name, size: info.size, createdAt: Math.floor(info.mtimeMs) }
  } finally {
    await rm(temp, { force: true })
  }
}

async function databaseBytes(path: string) {
  let total = (await stat(path)).size
  for (const suffix of ['-wal', '-shm']) {
    try {
      total += (await stat(path + suffix)).size
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error
    }
  }
  return total
}

export async function runOrphanAssetGc(app: FastifyInstance, persist = app.persistDirtyRooms, minAgeMs = day) {
  const sql = app.db.$client
  await retryBlobDeletions(app)
  const cutoff = Date.now() - minAgeMs
  persist()
  const ids = sql.prepare(`
    SELECT id FROM assets WHERE visibility = 'private' AND MAX(created_at, COALESCE(visibility_changed_at, 0), COALESCE(last_claimed_at, 0)) <= ?
    AND NOT EXISTS (SELECT 1 FROM asset_refs WHERE asset_id = assets.id)
    AND NOT EXISTS (SELECT 1 FROM snapshot_asset_refs WHERE asset_id = assets.id)
    AND NOT EXISTS (SELECT 1 FROM notebooks WHERE thumb_asset_id = assets.id)
    AND NOT EXISTS (SELECT 1 FROM drops WHERE asset_id = assets.id AND deleted_at IS NULL)
  `).pluck().all(cutoff) as string[]
  let deleted = 0
  for (const id of ids) {
    // Recheck age, visibility and references transactionally after each async file deletion.
    const result = await removeAsset(app, id, persist, { gcCutoff: cutoff })
    if (result && typeof result !== 'number') deleted++
  }
  const now = Date.now()
  sql.prepare("INSERT OR REPLACE INTO settings(key,value_json,updated_at) VALUES('last_gc_at',?,?)")
    .run(JSON.stringify(now), now)
  return deleted
}

export function registerBackup(
  app: FastifyInstance, prune: () => void, persist: () => void,
  intervalMs = app.env.NODE_ENV === 'test' ? 0 : day,
) {
  const directory = join(app.env.DATA_DIR, 'backups')
  const auth = { onRequest: requireSession }
  let running: Promise<BackupItem> | undefined
  function run() {
    if (!running) {
      persist()
      running = snapshot(app, directory).finally(() => { running = undefined })
    }
    return running
  }

  app.get('/api/backup/status', auth, async (): Promise<BackupStatus> => {
    const backups = await list(directory)
    const sql = app.db.$client
    const lastGcAt = sql.prepare("SELECT updated_at FROM settings WHERE key='last_gc_at'").pluck().get() as number | undefined
    return {
      backups, lastBackupAt: backups[0]?.createdAt ?? null, lastGcAt: lastGcAt ?? null,
      dbBytes: await databaseBytes(sql.name), assetBytes: await app.storage.getUsageBytes(),
      assetCount: sql.prepare('SELECT count(*) FROM assets').pluck().get() as number,
    }
  })
  app.post('/api/backup/run', auth, async (_request, reply) => reply.code(201).send(await run()))
  let exporting = false
  app.get('/api/backup/download', auth, async (_request, reply) => {
    if (exporting) return fail(reply, 429, 'EXPORT_BUSY', 'Backup download already in progress')
    exporting = true
    try {
      persist()
      const archive = await downloadArchive(app)
      if (reply.raw.destroyed) {
        archive.destroy()
        return
      }
      reply.type('application/gzip').header('Cache-Control', 'no-store')
        .header('Content-Disposition', 'attachment; filename="edgeless-backup-' + stamp() + '.tar.gz"').send(archive)
      await finished(reply.raw, { cleanup: true }).catch(error => {
        if (!reply.raw.destroyed) throw error
      })
    } finally {
      exporting = false
    }
  })

  if (intervalMs <= 0) return
  let job: Promise<void> | undefined
  async function maintain() {
    await run()
    prune()
    await runOrphanAssetGc(app, persist)
  }
  const timer = setInterval(() => {
    job ??= maintain().catch(error => app.log.error(error, 'Daily maintenance failed'))
      .finally(() => { job = undefined })
  }, intervalMs).unref()
  app.addHook('onClose', async () => {
    clearInterval(timer)
    await job
  })
}
