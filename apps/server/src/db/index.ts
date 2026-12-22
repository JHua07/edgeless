import { mkdirSync } from 'node:fs'
import { join } from 'node:path'
import Database from 'better-sqlite3'
import { drizzle } from 'drizzle-orm/better-sqlite3'
import { migrate } from './migrate.js'
import * as schema from './schema.js'

export function openDatabase(dataDir: string) {
  const directory = join(dataDir, 'db')
  mkdirSync(directory, { recursive: true })
  const sqlite = new Database(join(directory, 'edgeless.sqlite'))
  try {
    sqlite.pragma('busy_timeout = 5000')
    sqlite.pragma('journal_mode = WAL')
    sqlite.pragma('synchronous = NORMAL')
    sqlite.pragma('foreign_keys = ON')
    migrate(sqlite)
    return drizzle(sqlite, { schema })
  } catch (error) {
    sqlite.close()
    throw error
  }
}

export type Db = ReturnType<typeof openDatabase>
