import type Database from 'better-sqlite3'
import { documentAssetIds, insertSnapshotRefs, readSnapshot } from '../modules/sync/snapshot-assets.js'
import { parseViewport } from './schema.js'

const migrations = [
  {
    version: 1,
    name: '0001_initial',
    sql: `
      CREATE TABLE IF NOT EXISTS folders (
        id TEXT PRIMARY KEY NOT NULL, name TEXT NOT NULL,
        sort_order INTEGER NOT NULL DEFAULT 0, created_at INTEGER NOT NULL
      );
      CREATE TABLE IF NOT EXISTS assets (
        id TEXT PRIMARY KEY NOT NULL, sha256 TEXT NOT NULL UNIQUE,
        original_name TEXT NOT NULL, mime TEXT NOT NULL, size INTEGER NOT NULL,
        width INTEGER, height INTEGER, storage_key TEXT NOT NULL, preview_key TEXT, thumb_key TEXT,
        visibility TEXT NOT NULL DEFAULT 'private' CHECK (visibility IN ('private','public')),
        public_slug TEXT UNIQUE, created_at INTEGER NOT NULL
      );
      CREATE TABLE IF NOT EXISTS notebooks (
        id TEXT PRIMARY KEY NOT NULL, folder_id TEXT REFERENCES folders(id) ON DELETE SET NULL,
        title TEXT NOT NULL, tags_json TEXT NOT NULL DEFAULT '[]', pinned INTEGER NOT NULL DEFAULT 0,
        doc_state BLOB, thumb_asset_id TEXT REFERENCES assets(id) ON DELETE SET NULL,
        updated_at INTEGER NOT NULL, deleted_at INTEGER
      );
      CREATE TABLE IF NOT EXISTS notebook_snapshots (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        notebook_id TEXT NOT NULL REFERENCES notebooks(id) ON DELETE CASCADE,
        doc_state BLOB NOT NULL, reason TEXT NOT NULL, created_at INTEGER NOT NULL
      );
      CREATE TABLE IF NOT EXISTS asset_refs (
        asset_id TEXT NOT NULL REFERENCES assets(id), ref_type TEXT NOT NULL, ref_id TEXT NOT NULL,
        PRIMARY KEY (asset_id, ref_type, ref_id)
      );
      CREATE TABLE IF NOT EXISTS drops (
        seq INTEGER PRIMARY KEY AUTOINCREMENT, client_id TEXT NOT NULL UNIQUE,
        kind TEXT NOT NULL, status TEXT NOT NULL, text_content TEXT,
        asset_id TEXT REFERENCES assets(id), device_label TEXT, pinned INTEGER NOT NULL DEFAULT 0,
        created_at INTEGER NOT NULL, deleted_at INTEGER
      );
      CREATE TABLE IF NOT EXISTS sessions (
        id TEXT PRIMARY KEY NOT NULL, token_hash TEXT NOT NULL UNIQUE, device_label TEXT NOT NULL,
        user_agent TEXT NOT NULL, ip TEXT NOT NULL, last_seen_at INTEGER NOT NULL,
        expires_at INTEGER NOT NULL, created_at INTEGER NOT NULL
      );
      CREATE TABLE IF NOT EXISTS api_tokens (
        id TEXT PRIMARY KEY NOT NULL, name TEXT NOT NULL, token_hash TEXT NOT NULL UNIQUE,
        scope TEXT NOT NULL, last_used_at INTEGER, created_at INTEGER NOT NULL, revoked_at INTEGER
      );
      CREATE TABLE IF NOT EXISTS settings (
        key TEXT PRIMARY KEY NOT NULL, value_json TEXT NOT NULL, updated_at INTEGER NOT NULL
      );
      CREATE VIRTUAL TABLE IF NOT EXISTS notebooks_fts USING fts5(notebook_id UNINDEXED, title, extracted_text);
      CREATE VIRTUAL TABLE IF NOT EXISTS drops_fts USING fts5(seq UNINDEXED, text_content, file_name);
    `,
  },
  {
    version: 2,
    name: '0002_indexes_and_checks',
    // Rebuild the two legacy M0 tables so existing databases also enforce CHECKs.
    sql: `
      ALTER TABLE asset_refs RENAME TO old_asset_refs;
      CREATE TABLE asset_refs (
        asset_id TEXT NOT NULL REFERENCES assets(id),
        ref_type TEXT NOT NULL CHECK (ref_type IN ('notebook', 'drop')), ref_id TEXT NOT NULL,
        PRIMARY KEY (asset_id, ref_type, ref_id)
      );
      INSERT INTO asset_refs SELECT asset_id, ref_type, ref_id FROM old_asset_refs;
      DROP TABLE old_asset_refs;

      ALTER TABLE drops RENAME TO old_drops;
      CREATE TABLE drops (
        seq INTEGER PRIMARY KEY AUTOINCREMENT, client_id TEXT NOT NULL UNIQUE,
        kind TEXT NOT NULL CHECK (kind IN ('text', 'image', 'file')),
        status TEXT NOT NULL CHECK (status IN ('uploading', 'ready', 'failed')), text_content TEXT,
        asset_id TEXT REFERENCES assets(id), device_label TEXT, pinned INTEGER NOT NULL DEFAULT 0,
        created_at INTEGER NOT NULL, deleted_at INTEGER
      );
      INSERT INTO drops SELECT seq, client_id, kind, status, text_content, asset_id,
        device_label, pinned, created_at, deleted_at FROM old_drops;
      -- Preserve the high-water mark even when the latest drop was deleted.
      UPDATE sqlite_sequence SET seq = max(seq, (SELECT seq FROM sqlite_sequence WHERE name = 'old_drops'))
        WHERE name = 'drops' AND EXISTS (SELECT 1 FROM sqlite_sequence WHERE name = 'old_drops');
      DROP TABLE old_drops;

      CREATE INDEX idx_notebook_snapshots_notebook_created ON notebook_snapshots(notebook_id, created_at DESC);
      CREATE INDEX idx_asset_refs_target ON asset_refs(ref_type, ref_id);
      CREATE INDEX idx_sessions_expires_at ON sessions(expires_at);
      CREATE INDEX idx_drops_created_at ON drops(created_at DESC);
    `,
  },
  {
    version: 3,
    name: '0003_m2_drop_meta',
    sql: `
      ALTER TABLE drops ADD COLUMN file_name TEXT;
      ALTER TABLE drops ADD COLUMN file_size INTEGER;
      CREATE INDEX idx_drops_asset ON drops(asset_id);
      CREATE INDEX idx_notebooks_thumb ON notebooks(thumb_asset_id);
    `,
  },
  {
    version: 4,
    name: '0004_m2_asset_visibility_ts',
    sql: `
      ALTER TABLE assets ADD COLUMN visibility_changed_at INTEGER;
      UPDATE assets SET public_slug = NULL, visibility_changed_at = CAST(unixepoch('subsec') * 1000 AS INTEGER)
        WHERE visibility = 'private' AND public_slug IS NOT NULL;
      ALTER TABLE drops ADD COLUMN declared_sha256 TEXT;
      UPDATE drops SET declared_sha256 = (SELECT sha256 FROM assets WHERE assets.id = drops.asset_id)
        WHERE asset_id IS NOT NULL AND deleted_at IS NULL;
      UPDATE drops SET text_content = NULL, file_name = NULL, asset_id = NULL WHERE deleted_at IS NOT NULL;
    `,
  },
  {
    version: 5,
    name: '0005_m3_snapshot_refs_and_gen',
    sql: `
      CREATE TABLE snapshot_asset_refs (
        snapshot_id INTEGER NOT NULL REFERENCES notebook_snapshots(id) ON DELETE CASCADE,
        asset_id TEXT NOT NULL REFERENCES assets(id) ON DELETE CASCADE,
        PRIMARY KEY (snapshot_id, asset_id)
      );
      CREATE INDEX idx_snapshot_asset_refs_asset ON snapshot_asset_refs(asset_id);
      ALTER TABLE notebooks ADD COLUMN restore_generation INTEGER NOT NULL DEFAULT 0;
    `,
    backfill(sqlite: Database.Database) {
      // Read one blob at a time, without holding an active SQLite iterator across writes.
      const next = sqlite.prepare('SELECT id, doc_state FROM notebook_snapshots WHERE id > ? ORDER BY id LIMIT 1')
      let cursor = 0
      for (;;) {
        const row = next.get(cursor) as { id: number, doc_state: Buffer } | undefined
        if (!row) break
        insertSnapshotRefs(sqlite, row.id, documentAssetIds(readSnapshot(row.doc_state)))
        cursor = row.id
      }
    },
  },
  {
    version: 6,
    name: '0006_canvas_background_and_viewport',
    sql: `
      ALTER TABLE notebooks ADD COLUMN canvas_background TEXT NOT NULL DEFAULT 'plain'
        CHECK (canvas_background IN ('plain', 'dots', 'grid', 'lines'));
      ALTER TABLE notebooks ADD COLUMN viewport_json TEXT;
    `,
  },
  {
    version: 7,
    name: '0007_token_scopes_and_resilience',
    sql: `
      -- No inbound references before v7. Keep foreign key enforcement enabled.
      CREATE TABLE api_tokens_v7 (
        id TEXT PRIMARY KEY NOT NULL, name TEXT NOT NULL, token_hash TEXT NOT NULL UNIQUE,
        scope TEXT NOT NULL CHECK (scope IN ('upload:public', 'drops:write')),
        last_used_at INTEGER, created_at INTEGER NOT NULL, revoked_at INTEGER
      );
      INSERT INTO api_tokens_v7
        SELECT id, name, token_hash, 'upload:public', last_used_at, created_at, revoked_at FROM api_tokens;
      DROP TABLE api_tokens;
      ALTER TABLE api_tokens_v7 RENAME TO api_tokens;
      CREATE TABLE token_drop_idempotency (
        token_id TEXT NOT NULL REFERENCES api_tokens(id) ON DELETE CASCADE,
        idempotency_key TEXT NOT NULL, digest TEXT NOT NULL, receipt_json TEXT NOT NULL,
        PRIMARY KEY (token_id, idempotency_key)
      );
      ALTER TABLE assets ADD COLUMN last_claimed_at INTEGER;
      CREATE TABLE pending_blob_deletions (
        storage_key TEXT PRIMARY KEY NOT NULL, created_at INTEGER NOT NULL
      );
      ALTER TABLE notebooks ADD COLUMN viewport_seq INTEGER NOT NULL DEFAULT 0;
    `,
    backfill(sqlite: Database.Database) {
      const clear = sqlite.prepare('UPDATE notebooks SET viewport_json = NULL WHERE id = ?')
      const rows = sqlite.prepare('SELECT id, viewport_json FROM notebooks WHERE viewport_json IS NOT NULL')
      for (const row of rows.all() as { id: string, viewport_json: string }[]) {
        if (!parseViewport(row.viewport_json)) clear.run(row.id)
      }
      if (sqlite.prepare('PRAGMA foreign_key_check').get()) throw new Error('Migration foreign key check failed')
    },
  },
]

export function migrate(sqlite: Database.Database) {
  sqlite.transaction(() => {
    sqlite.exec(`
      CREATE TABLE IF NOT EXISTS schema_migrations (
        version INTEGER PRIMARY KEY, name TEXT NOT NULL, applied_at INTEGER NOT NULL
      )
    `)
    const applied = sqlite.prepare('SELECT 1 FROM schema_migrations WHERE version = ?')
    const record = sqlite.prepare('INSERT INTO schema_migrations (version, name, applied_at) VALUES (?, ?, ?)')
    for (const { version, name, sql, backfill } of migrations) {
      if (applied.get(version)) continue
      sqlite.exec(sql)
      backfill?.(sqlite)
      record.run(version, name, Date.now())
    }
  }).immediate()
}
