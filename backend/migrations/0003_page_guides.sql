CREATE TABLE IF NOT EXISTS page_guides (
  source_hash TEXT PRIMARY KEY,
  state TEXT NOT NULL CHECK (state IN ('pending', 'failed', 'complete')),
  content TEXT,
  attempted_at INTEGER NOT NULL
);
