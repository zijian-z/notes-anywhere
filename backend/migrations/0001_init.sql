-- Notes Anywhere 初始结构：批注 + AI 讨论轮次
CREATE TABLE IF NOT EXISTS annotations (
  id TEXT PRIMARY KEY,
  owner TEXT NOT NULL DEFAULT 'owner',
  url TEXT NOT NULL,               -- 归一化后的页面 URL（去掉 hash 与常见跟踪参数）
  origin TEXT NOT NULL,            -- 站点 origin，用于按站点聚合
  title TEXT,                      -- 创建时的页面标题
  heading_id TEXT,                 -- 最近上级标题的 DOM id（可能为空）
  heading_text TEXT,
  exact TEXT NOT NULL,             -- W3C TextQuoteSelector
  prefix TEXT NOT NULL DEFAULT '',
  suffix TEXT NOT NULL DEFAULT '',
  pos_start INTEGER,               -- W3C TextPositionSelector（相对页面可见正文全文）
  pos_end INTEGER,
  color TEXT NOT NULL DEFAULT 'yellow',
  note TEXT NOT NULL DEFAULT '',
  resolved INTEGER NOT NULL DEFAULT 0,
  anchor_status TEXT NOT NULL DEFAULT 'anchored',  -- anchored | fuzzy | orphaned（最近一次客户端回写）
  anchor_checked_at TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  deleted_at TEXT
);
CREATE INDEX IF NOT EXISTS idx_annotations_owner_url ON annotations(owner, url, created_at);
CREATE INDEX IF NOT EXISTS idx_annotations_updated ON annotations(updated_at);

CREATE TABLE IF NOT EXISTS discussion_turns (
  seq INTEGER PRIMARY KEY,
  id TEXT NOT NULL UNIQUE,
  annotation_id TEXT NOT NULL REFERENCES annotations(id),
  owner TEXT NOT NULL DEFAULT 'owner',
  question TEXT NOT NULL,
  answer TEXT,                     -- complete 时为回答；failed 时为失败原因
  state TEXT NOT NULL CHECK (state IN ('pending', 'failed', 'complete')),
  attempted_at INTEGER NOT NULL,   -- 用于识别超时“租约”，防止生成卡死
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_discussion_thread ON discussion_turns(annotation_id, owner, seq);
