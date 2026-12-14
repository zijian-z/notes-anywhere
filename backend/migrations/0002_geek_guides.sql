CREATE TABLE IF NOT EXISTS geek_guides (
  file TEXT NOT NULL,
  source_hash TEXT NOT NULL,
  state TEXT NOT NULL CHECK (state IN ('pending', 'failed', 'complete')),
  content TEXT,
  attempted_at INTEGER NOT NULL,
  PRIMARY KEY (file, source_hash)
);
