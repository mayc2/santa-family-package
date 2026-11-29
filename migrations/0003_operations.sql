CREATE TABLE maintenance_leases (
  job TEXT PRIMARY KEY,
  owner TEXT NOT NULL,
  lease_until INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);
CREATE TABLE maintenance_progress (
  job TEXT PRIMARY KEY,
  cursor TEXT NOT NULL DEFAULT '',
  next_run_at INTEGER NOT NULL DEFAULT 0,
  completed_at INTEGER
);
CREATE TABLE operations_heartbeat (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  started_at INTEGER NOT NULL,
  completed_at INTEGER,
  outcome TEXT NOT NULL CHECK (outcome IN ('running', 'complete', 'failed', 'frozen'))
);
CREATE TABLE workflow_restarts (
  revision_id TEXT PRIMARY KEY REFERENCES revisions(id),
  attempts INTEGER NOT NULL CHECK (attempts>0),
  state TEXT NOT NULL CHECK (state IN ('claimed','completed','unknown')),
  lease_token TEXT NOT NULL,
  lease_until INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);
CREATE TABLE notification_preferences (
  order_id TEXT PRIMARY KEY REFERENCES orders(id),
  reminders_opt_out INTEGER NOT NULL CHECK (reminders_opt_out IN (0, 1)),
  updated_at INTEGER NOT NULL
);
CREATE TABLE reminder_jobs (
  order_id TEXT NOT NULL REFERENCES orders(id),
  sequence INTEGER NOT NULL CHECK (sequence IN (1, 2)),
  due_at INTEGER NOT NULL,
  state TEXT NOT NULL CHECK (state IN ('pending', 'queued', 'suppressed')),
  PRIMARY KEY (order_id, sequence)
);
CREATE INDEX reminder_jobs_due ON reminder_jobs(state, due_at, order_id);
CREATE TABLE notification_deliveries (
  action_key TEXT PRIMARY KEY REFERENCES outbox_actions(action_key),
  order_id TEXT NOT NULL REFERENCES orders(id),
  purpose TEXT NOT NULL CHECK (purpose IN ('access', 'ready', 'refund', 'reminder', 'retention_notice', 'access_expiry')),
  state TEXT NOT NULL CHECK (state IN ('pending', 'sending', 'accepted', 'delivered', 'failed', 'unknown', 'suppressed', 'bounced')),
  provider_ref TEXT,
  attempted_at INTEGER,
  accepted_at INTEGER,
  updated_at INTEGER NOT NULL
);
CREATE INDEX notification_state ON notification_deliveries(state, updated_at, action_key);
CREATE TABLE notification_suppressions (
  buyer_ref TEXT PRIMARY KEY,
  evidence_ref TEXT NOT NULL,
  created_at INTEGER NOT NULL
);
CREATE TABLE retention_notices (
  order_id TEXT PRIMARY KEY REFERENCES orders(id),
  draft_version INTEGER NOT NULL,
  cutoff_at INTEGER NOT NULL,
  created_at INTEGER NOT NULL,
  action_key TEXT NOT NULL UNIQUE REFERENCES outbox_actions(action_key)
);
CREATE TABLE access_expiry_notices (
  order_id TEXT PRIMARY KEY REFERENCES orders(id),
  expires_at INTEGER NOT NULL,
  created_at INTEGER NOT NULL,
  action_key TEXT NOT NULL UNIQUE REFERENCES outbox_actions(action_key)
);
CREATE TABLE report_snapshots (
  day_utc TEXT NOT NULL,
  version INTEGER NOT NULL CHECK (version > 0),
  calculation_version INTEGER NOT NULL CHECK (calculation_version > 0),
  content_hash TEXT NOT NULL CHECK (length(content_hash) = 64),
  watermark INTEGER NOT NULL,
  report_json TEXT NOT NULL CHECK (json_valid(report_json)),
  generated_at INTEGER NOT NULL,
  PRIMARY KEY (day_utc, version),
  UNIQUE (day_utc, calculation_version, content_hash)
);
CREATE TABLE operations_alerts (
  code TEXT PRIMARY KEY,
  occurrences INTEGER NOT NULL CHECK (occurrences > 0),
  first_seen_at INTEGER NOT NULL,
  last_seen_at INTEGER NOT NULL
);
CREATE TABLE cost_journal (
  entry_id TEXT PRIMARY KEY,
  day_utc TEXT NOT NULL,
  category TEXT NOT NULL CHECK (category IN ('processor_fee','infrastructure','acquisition','other')),
  amount_minor_usd INTEGER NOT NULL CHECK (amount_minor_usd>=0),
  evidence_ref TEXT NOT NULL,
  actor_hash TEXT NOT NULL CHECK (length(actor_hash)=64),
  recorded_at INTEGER NOT NULL
);
CREATE INDEX cost_journal_day ON cost_journal(day_utc,category);
CREATE TRIGGER cost_journal_immutable BEFORE UPDATE ON cost_journal
BEGIN SELECT RAISE(ABORT,'immutable_cost_entry'); END;
CREATE TABLE cost_category_attestations (
  id TEXT PRIMARY KEY,
  day_utc TEXT NOT NULL,
  category TEXT NOT NULL CHECK (category IN ('processor_fee','infrastructure','acquisition','other')),
  entry_count INTEGER NOT NULL CHECK (entry_count>0),
  total_minor_usd INTEGER NOT NULL CHECK (total_minor_usd>=0),
  last_entry_rowid INTEGER NOT NULL,
  evidence_ref TEXT NOT NULL,
  actor_hash TEXT NOT NULL CHECK (length(actor_hash)=64),
  recorded_at INTEGER NOT NULL
);
CREATE INDEX cost_attestations_day ON cost_category_attestations(day_utc,category,recorded_at);
