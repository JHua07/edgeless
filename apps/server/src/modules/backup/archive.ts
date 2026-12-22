import { createReadStream } from 'node:fs'
import { mkdtemp, rm, stat } from 'node:fs/promises'
import { join } from 'node:path'
import { pipeline } from 'node:stream/promises'
import { createGzip } from 'node:zlib'
import Database from 'better-sqlite3'
import type { FastifyInstance } from 'fastify'
import { pack, type Pack } from 'tar-stream'
import { storageSegments } from '../../storage/index.js'
import { holdAssetFiles } from '../assets/remove.js'

async function populate(app: FastifyInstance, snapshot: string, archive: Pack) {
  const { size } = await stat(snapshot)
  const databaseEntry = archive.entry({ name: 'db/edgeless.sqlite', size, mode: 0o600 })
  await pipeline(createReadStream(snapshot), databaseEntry)
  const db = new Database(snapshot, { readonly: true })
  try {
    // Iterate the snapshotted inventory, not the live directory with in-progress writes.
    const keys = db.prepare('SELECT storage_key, preview_key, thumb_key FROM assets').raw()
    for (const row of keys.iterate() as Iterable<(string | null)[]>) {
      for (const key of row) {
        if (!key) continue
        const file = await app.storage.head(key)
        if (!file) throw new Error('Missing backup object')
        const name = 'assets/' + storageSegments(key).join('/')
        const source = await app.storage.getStream(key)
        if (archive.destroyed) {
          source.destroy()
          return
        }
        await pipeline(source, archive.entry({ name, size: file.size, mode: 0o600 }))
      }
    }
    archive.finalize()
  } finally {
    db.close()
  }
}

export async function downloadArchive(app: FastifyInstance) {
  const dir = await mkdtemp(join(app.env.DATA_DIR, '.export-'))
  const snapshot = join(dir, 'edgeless.sqlite')
  const release = holdAssetFiles(app)
  async function cleanup() {
    release()
    await rm(dir, { recursive: true, force: true, maxRetries: 3 })
  }
  try {
    await app.db.$client.backup(snapshot)
    const archive = pack()
    const gzip = createGzip()
    const compress = pipeline(archive, gzip)
    const produce = populate(app, snapshot, archive).catch(error => archive.destroy(error))
    void Promise.allSettled([compress, produce]).then(cleanup)
      .catch(error => app.log.error(error, 'Temporary backup cleanup failed'))
    return gzip
  } catch (error) {
    await cleanup()
    throw error
  }
}
