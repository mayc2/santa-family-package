-- Durable, bounded verification probes. No customer content or bearer secrets.
CREATE TABLE delivery_checks (
  order_id TEXT PRIMARY KEY REFERENCES orders(id),
  revision_id TEXT NOT NULL REFERENCES revisions(id),
  deletion_generation INTEGER NOT NULL,
  lease_token TEXT,
  lease_until INTEGER,
  checked_at INTEGER,
  next_check_at INTEGER NOT NULL,
  result TEXT NOT NULL CHECK(result IN ('checking','healthy','unknown','repair_pending','refund_pending','ineligible','review_required')),
  evidence_hash TEXT
);
CREATE INDEX delivery_checks_due ON delivery_checks(next_check_at, order_id);

ALTER TABLE admission_control ADD COLUMN last_operator_action TEXT;

CREATE TABLE operator_audit (
  id TEXT PRIMARY KEY,
  actor_hash TEXT NOT NULL,
  action TEXT NOT NULL CHECK(action IN ('sales_pause','sales_resume','cost_entry')),
  evidence_hash TEXT NOT NULL,
  created_at INTEGER NOT NULL
);

CREATE TABLE maintenance_monitor (
  id INTEGER PRIMARY KEY CHECK(id=1),
  last_completed_at INTEGER NOT NULL
);
