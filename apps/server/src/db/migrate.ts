import type Database from 'better-sqlite3'

export function migrate(sqlite: Database.Database) {
  sqlite.transaction(() => {
    sqlite.exec(`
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
    `)
  })()
}
