ALTER TABLE daily_usage RENAME TO daily_usage_legacy;
CREATE TABLE daily_usage (
  day TEXT NOT NULL,
  provider TEXT NOT NULL,
  attempts INTEGER NOT NULL DEFAULT 0,
  successes INTEGER NOT NULL DEFAULT 0,
  failures INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (day, provider)
);
INSERT INTO daily_usage(day,provider,attempts,successes,failures)
  SELECT day,provider,calls,0,0 FROM daily_usage_legacy;
DROP TABLE daily_usage_legacy;
CREATE TABLE IF NOT EXISTS knowledge_articles (
  canonical_url TEXT PRIMARY KEY,
  title TEXT NOT NULL,
  body_text TEXT NOT NULL,
  published_at TEXT,
  updated_at TEXT,
  content_hash TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active','inactive')),
  synced_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_articles_status_updated ON knowledge_articles(status, updated_at DESC);
CREATE TABLE IF NOT EXISTS sync_runs (
  id TEXT PRIMARY KEY,
  started_at TEXT NOT NULL,
  finished_at TEXT,
  status TEXT NOT NULL,
  fetched INTEGER NOT NULL DEFAULT 0,
  changed INTEGER NOT NULL DEFAULT 0,
  removed INTEGER NOT NULL DEFAULT 0,
  error_code TEXT
);
CREATE TABLE IF NOT EXISTS service_requests (
  reference TEXT PRIMARY KEY,
  idempotency_key TEXT UNIQUE,
  category TEXT NOT NULL,
  encrypted_payload TEXT NOT NULL,
  payload_iv TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'new' CHECK (status IN ('new','reviewing','contacted','closed','deleted')),
  consent_version TEXT NOT NULL,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  delete_after TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_requests_status_created ON service_requests(status, created_at DESC);
CREATE TABLE IF NOT EXISTS feedback (
  id TEXT PRIMARY KEY,
  rating TEXT NOT NULL CHECK (rating IN ('helpful','not_helpful')),
  category TEXT,
  comment TEXT,
  created_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS faqs (
  id TEXT PRIMARY KEY,
  question TEXT NOT NULL,
  answer TEXT NOT NULL,
  language TEXT NOT NULL CHECK (language IN ('en','bn')),
  active INTEGER NOT NULL DEFAULT 1,
  updated_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS settings (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS admin_audit (
  id TEXT PRIMARY KEY,
  action TEXT NOT NULL,
  target_ref TEXT,
  created_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS monthly_usage (
  month TEXT NOT NULL,
  provider TEXT NOT NULL,
  calls INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (month, provider)
);
