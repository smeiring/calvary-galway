-- One row per content file. Until a file is edited it has no row and the JSON in src/content is used.
CREATE TABLE content (
  file TEXT PRIMARY KEY,
  version INTEGER NOT NULL,
  json TEXT NOT NULL
);

-- Every saved version. The primary key also stops two people saving over each other.
CREATE TABLE content_history (
  file TEXT NOT NULL,
  version INTEGER NOT NULL,
  json TEXT NOT NULL,
  saved_by TEXT NOT NULL,
  saved_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (file, version)
);

CREATE TABLE recordings (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  slug TEXT NOT NULL UNIQUE,
  title TEXT NOT NULL,
  date TEXT NOT NULL,
  speaker TEXT NOT NULL DEFAULT '',
  passage TEXT NOT NULL DEFAULT '',
  series TEXT NOT NULL DEFAULT '',
  summary TEXT NOT NULL DEFAULT '',
  published INTEGER NOT NULL DEFAULT 0,
  drive_file_id TEXT NOT NULL UNIQUE,
  -- archived: the video is only in Drive. copying, ready or failed: the state of the copy on Cloudflare.
  video TEXT NOT NULL DEFAULT 'archived' CHECK (video IN ('archived', 'copying', 'ready', 'failed')),
  r2_key TEXT,
  size INTEGER NOT NULL DEFAULT 0,
  copied INTEGER NOT NULL DEFAULT 0,
  error TEXT NOT NULL DEFAULT '',
  updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX recordings_public ON recordings (published, video, date DESC);
