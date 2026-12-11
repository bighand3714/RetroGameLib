/**
 * VITRINE 数据库 DDL (SQLite 3.50+ / FTS5 trigram 支持)
 */

export const SQL_INIT_SCHEMA = `
PRAGMA journal_mode = WAL;
PRAGMA synchronous = NORMAL;
PRAGMA foreign_keys = ON;

CREATE TABLE IF NOT EXISTS storage_roots (
  id                   INTEGER PRIMARY KEY AUTOINCREMENT,
  kind                 TEXT NOT NULL CHECK (kind IN ('fs', 'saf', 'local', 'nas_mount', 'nas_webdav', 'vitrine_server')),
  uri                  TEXT NOT NULL UNIQUE,
  display_name         TEXT NOT NULL,
  platform_hint        TEXT,
  writable             INTEGER NOT NULL DEFAULT 1,
  is_default_local     INTEGER NOT NULL DEFAULT 0,
  permission_ok        INTEGER NOT NULL DEFAULT 1,
  last_scanned_at      TEXT,
  created_at           TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS platforms (
  id                   TEXT PRIMARY KEY,
  name                 TEXT NOT NULL,
  manufacturer         TEXT,
  release_year         INTEGER,
  ss_system_id         INTEGER,
  family               TEXT NOT NULL,
  rom_exts             TEXT NOT NULL,
  model_glb            TEXT,
  console_img          TEXT,
  box_format           TEXT NOT NULL,
  cart_format          TEXT,
  accent               TEXT NOT NULL,
  view_mode            TEXT NOT NULL DEFAULT 'auto' CHECK (view_mode IN ('auto', 'multi', 'single')),
  sort_index           INTEGER NOT NULL DEFAULT 0
);

CREATE TABLE IF NOT EXISTS works (
  id                   INTEGER PRIMARY KEY AUTOINCREMENT,
  platform_id          TEXT NOT NULL REFERENCES platforms(id) ON DELETE CASCADE,
  ss_game_id           INTEGER,
  dat_parent_name      TEXT,
  title                TEXT NOT NULL,
  title_alt            TEXT DEFAULT '',
  sort_title           TEXT NOT NULL,
  pinyin               TEXT DEFAULT '',
  year                 INTEGER,
  developer            TEXT DEFAULT '',
  publisher            TEXT DEFAULT '',
  players              TEXT,
  rating               REAL,
  synopsis             TEXT DEFAULT '',
  genres               TEXT DEFAULT '[]',
  default_release_id   INTEGER,
  last_release_id      INTEGER,
  has_save             INTEGER NOT NULL DEFAULT 0,
  last_save_at         TEXT,
  last_played_at       TEXT,
  play_seconds         INTEGER NOT NULL DEFAULT 0,
  play_count           INTEGER NOT NULL DEFAULT 0,
  is_favorite          INTEGER NOT NULL DEFAULT 0,
  hidden               INTEGER NOT NULL DEFAULT 0,
  created_at           TEXT NOT NULL,
  updated_at           TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS releases (
  id                   INTEGER PRIMARY KEY AUTOINCREMENT,
  work_id              INTEGER NOT NULL REFERENCES works(id) ON DELETE CASCADE,
  region               TEXT NOT NULL,
  language             TEXT,
  version              TEXT,
  edition_title        TEXT,
  is_hack              INTEGER NOT NULL DEFAULT 0,
  is_translation       INTEGER NOT NULL DEFAULT 0,
  is_default           INTEGER NOT NULL DEFAULT 0,
  disc_count           INTEGER NOT NULL DEFAULT 1,
  has_independent_support INTEGER NOT NULL DEFAULT 0,
  emulator_override    TEXT
);

CREATE TABLE IF NOT EXISTS files (
  id                   INTEGER PRIMARY KEY AUTOINCREMENT,
  release_id           INTEGER NOT NULL REFERENCES releases(id) ON DELETE CASCADE,
  storage_root_id      INTEGER NOT NULL REFERENCES storage_roots(id) ON DELETE CASCADE,
  locator              TEXT NOT NULL UNIQUE,
  file_name            TEXT NOT NULL,
  file_size            INTEGER NOT NULL,
  disc_index           INTEGER NOT NULL DEFAULT 1,
  crc32                TEXT,
  sha1                 TEXT,
  is_missing           INTEGER NOT NULL DEFAULT 0,
  scanned_at           TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS assets (
  id                   INTEGER PRIMARY KEY AUTOINCREMENT,
  work_id              INTEGER NOT NULL REFERENCES works(id) ON DELETE CASCADE,
  release_id           INTEGER REFERENCES releases(id) ON DELETE CASCADE,
  kind                 TEXT NOT NULL,
  source_locator       TEXT NOT NULL,
  cache_rel_path       TEXT,
  width                INTEGER,
  height               INTEGER,
  dominant_color       TEXT,
  blurhash             TEXT,
  created_at           TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_works_plat ON works(platform_id, sort_title);
CREATE INDEX IF NOT EXISTS idx_releases_work ON releases(work_id);
CREATE INDEX IF NOT EXISTS idx_assets_work_kind ON assets(work_id, kind);
`;
