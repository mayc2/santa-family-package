PRAGMA foreign_keys = ON;

CREATE TABLE admission_control (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  max_open_orders INTEGER NOT NULL CHECK (max_open_orders >= 0),
  max_reserved_cost_micros INTEGER NOT NULL CHECK (max_reserved_cost_micros >= 0),
  sales_paused INTEGER NOT NULL CHECK (sales_paused IN (0, 1)),
  updated_at INTEGER NOT NULL CHECK (updated_at >= 0)
);

CREATE TABLE orders (
  id TEXT PRIMARY KEY,
  buyer_ref TEXT NOT NULL,
  amount_minor INTEGER NOT NULL CHECK (amount_minor > 0),
  currency TEXT NOT NULL CHECK (length(currency) = 3),
  policy_json TEXT NOT NULL CHECK (json_valid(policy_json)),
  payment_state TEXT NOT NULL DEFAULT 'pending' CHECK (payment_state IN ('pending', 'paid', 'failed', 'disputed')),
  personalization_state TEXT NOT NULL DEFAULT 'not_started' CHECK (personalization_state IN ('not_started', 'draft', 'submitted')),
  fulfillment_state TEXT NOT NULL DEFAULT 'not_started' CHECK (fulfillment_state IN ('not_started', 'queued', 'running', 'ready', 'failed', 'cancelled')),
  refund_state TEXT NOT NULL DEFAULT 'none' CHECK (refund_state IN ('none', 'eligible', 'requested', 'pending', 'succeeded', 'failed')),
  dispute_state TEXT NOT NULL DEFAULT 'none' CHECK (dispute_state IN ('none', 'open', 'won', 'lost')),
  payment_ref TEXT UNIQUE,
  paid_at INTEGER,
  initial_ready_at INTEGER,
  latest_revision_id TEXT,
  active_revision_id TEXT,
  corrections_used INTEGER NOT NULL DEFAULT 0 CHECK (corrections_used >= 0),
  credited_minor INTEGER NOT NULL DEFAULT 0 CHECK (credited_minor >= 0 AND credited_minor <= amount_minor),
  financial_review_required INTEGER NOT NULL DEFAULT 0 CHECK (financial_review_required IN (0,1)),
  stop_billable_at INTEGER,
  deletion_generation INTEGER NOT NULL DEFAULT 0 CHECK (deletion_generation >= 0),
  content_state TEXT NOT NULL DEFAULT 'active' CHECK (content_state IN ('active', 'deleting', 'deleted')),
  created_at INTEGER NOT NULL CHECK (created_at >= 0),
  updated_at INTEGER NOT NULL CHECK (updated_at >= created_at),
  CHECK ((paid_at IS NULL AND payment_ref IS NULL) OR (paid_at IS NOT NULL AND payment_ref IS NOT NULL))
);
CREATE INDEX orders_buyer ON orders(buyer_ref, created_at, id);
CREATE INDEX orders_refund ON orders(refund_state, updated_at, id);

CREATE TABLE checkout_reservations (
  attempt_key TEXT PRIMARY KEY,
  order_id TEXT NOT NULL UNIQUE REFERENCES orders(id),
  session_ref TEXT UNIQUE,
  return_nonce_hash TEXT NOT NULL,
  return_claim_token TEXT,
  return_claimed_at INTEGER,
  reserved_cost_micros INTEGER NOT NULL CHECK (reserved_cost_micros >= 0),
  status TEXT NOT NULL DEFAULT 'reserved' CHECK (status IN ('reserved', 'payable', 'paid', 'expired', 'failed')),
  capacity_released_at INTEGER,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  CHECK ((return_claim_token IS NULL) = (return_claimed_at IS NULL))
);
CREATE INDEX checkout_capacity ON checkout_reservations(capacity_released_at, status);
CREATE INDEX checkout_reconcile ON checkout_reservations(status, updated_at, attempt_key);

CREATE TABLE event_inbox (
  provider TEXT NOT NULL,
  event_id TEXT NOT NULL,
  event_hash TEXT NOT NULL,
  order_id TEXT REFERENCES orders(id),
  kind TEXT NOT NULL,
  outcome TEXT NOT NULL CHECK (outcome IN ('received', 'applied', 'rejected')),
  received_at INTEGER NOT NULL,
  processed_at INTEGER,
  PRIMARY KEY (provider, event_id)
);

CREATE TABLE drafts (
  order_id TEXT PRIMARY KEY REFERENCES orders(id),
  version INTEGER NOT NULL CHECK (version > 0),
  payload_json TEXT CHECK (payload_json IS NULL OR json_valid(payload_json)),
  payload_hash TEXT,
  child_count INTEGER CHECK (child_count > 0),
  authority_ref TEXT,
  deletion_generation INTEGER NOT NULL CHECK (deletion_generation >= 0),
  saved_at INTEGER NOT NULL,
  CHECK ((payload_json IS NULL) = (payload_hash IS NULL)),
  CHECK ((payload_json IS NULL) = (authority_ref IS NULL)),
  CHECK ((payload_json IS NULL) = (child_count IS NULL))
);
CREATE INDEX drafts_retention ON drafts(saved_at, order_id);

CREATE TABLE revisions (
  id TEXT PRIMARY KEY,
  order_id TEXT NOT NULL REFERENCES orders(id),
  sequence INTEGER NOT NULL CHECK (sequence > 0),
  submission_key TEXT NOT NULL,
  purpose TEXT NOT NULL CHECK (purpose IN ('initial', 'correction', 'repair')),
  source_draft_version INTEGER NOT NULL CHECK (source_draft_version > 0),
  payload_json TEXT CHECK (payload_json IS NULL OR json_valid(payload_json)),
  payload_hash TEXT,
  child_count INTEGER NOT NULL CHECK (child_count BETWEEN 1 AND 4),
  authority_ref TEXT NOT NULL,
  repair_evidence_ref TEXT,
  source_revision_id TEXT REFERENCES revisions(id),
  recipe_version TEXT NOT NULL,
  workflow_id TEXT NOT NULL UNIQUE,
  submitted_at INTEGER NOT NULL,
  deadline_at INTEGER NOT NULL CHECK (deadline_at > submitted_at),
  ready_at INTEGER CHECK (ready_at >= submitted_at),
  status TEXT NOT NULL CHECK (status IN ('queued', 'running', 'ready', 'failed', 'cancelled')),
  deletion_generation INTEGER NOT NULL,
  terminal_reason TEXT,
  terminal_at INTEGER,
  UNIQUE (order_id, sequence),
  UNIQUE (order_id, submission_key),
  CHECK ((status = 'ready') = (ready_at IS NOT NULL)),
  CHECK (purpose <> 'repair' OR repair_evidence_ref IS NOT NULL)
);
CREATE UNIQUE INDEX revision_one_initial ON revisions(order_id) WHERE purpose = 'initial';
CREATE UNIQUE INDEX revision_one_repair_per_source ON revisions(source_revision_id) WHERE purpose='repair';
CREATE UNIQUE INDEX revision_one_active ON revisions(order_id) WHERE status IN ('queued', 'running');
CREATE INDEX revisions_deadlines ON revisions(status, deadline_at, id);

CREATE TABLE outbox_actions (
  action_key TEXT PRIMARY KEY,
  order_id TEXT NOT NULL REFERENCES orders(id),
  revision_id TEXT REFERENCES revisions(id),
  kind TEXT NOT NULL CHECK (kind IN ('fulfill', 'notify_access', 'notify_ready', 'notify_refund', 'notify_reminder', 'notify_retention', 'notify_expiry', 'refund', 'delete')),
  state TEXT NOT NULL DEFAULT 'pending' CHECK (state IN ('pending', 'leased', 'completed', 'failed', 'unknown', 'cancelled')),
  attempts INTEGER NOT NULL DEFAULT 0 CHECK (attempts >= 0),
  available_at INTEGER NOT NULL,
  lease_token TEXT,
  lease_until INTEGER,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  CHECK ((lease_token IS NULL) = (lease_until IS NULL))
);
CREATE INDEX outbox_due ON outbox_actions(state, available_at, action_key);
CREATE INDEX outbox_leases ON outbox_actions(state, lease_until, action_key);

CREATE TABLE provider_limits (
  provider TEXT PRIMARY KEY,
  max_concurrency INTEGER NOT NULL CHECK (max_concurrency >= 0)
);
CREATE TABLE provider_attempts (
  id TEXT PRIMARY KEY,
  action_key TEXT NOT NULL,
  order_id TEXT NOT NULL REFERENCES orders(id),
  revision_id TEXT NOT NULL REFERENCES revisions(id),
  attempt_number INTEGER NOT NULL CHECK (attempt_number > 0),
  provider TEXT NOT NULL REFERENCES provider_limits(provider),
  provider_ref TEXT,
  output_ref TEXT,
  status TEXT NOT NULL CHECK (status IN ('in_flight', 'succeeded', 'failed', 'unknown')),
  lease_token TEXT NOT NULL UNIQUE,
  lease_until INTEGER NOT NULL,
  estimated_cost_micros INTEGER NOT NULL CHECK (estimated_cost_micros >= 0),
  actual_cost_micros INTEGER CHECK (actual_cost_micros >= 0),
  deletion_generation INTEGER NOT NULL,
  started_at INTEGER NOT NULL,
  finished_at INTEGER,
  UNIQUE (action_key, attempt_number)
);
CREATE UNIQUE INDEX provider_action_unresolved ON provider_attempts(action_key) WHERE status IN ('in_flight', 'unknown', 'succeeded');
CREATE INDEX provider_attempts_order ON provider_attempts(order_id, status);
CREATE INDEX provider_attempts_stale ON provider_attempts(status, lease_until, id);
CREATE TABLE provider_leases (
  token TEXT PRIMARY KEY,
  attempt_id TEXT NOT NULL UNIQUE REFERENCES provider_attempts(id),
  provider TEXT NOT NULL REFERENCES provider_limits(provider),
  state TEXT NOT NULL CHECK (state IN ('held', 'uncertain')),
  expires_at INTEGER NOT NULL
);
CREATE INDEX provider_lease_capacity ON provider_leases(provider, state);

CREATE TABLE artifact_records (
  revision_id TEXT NOT NULL REFERENCES revisions(id),
  child_slot INTEGER NOT NULL CHECK (child_slot BETWEEN 0 AND 3),
  kind TEXT NOT NULL CHECK (kind IN ('letter_pdf', 'certificate_pdf', 'audio_mp3')),
  object_key TEXT NOT NULL UNIQUE,
  sha256 TEXT NOT NULL CHECK (length(sha256) = 64),
  byte_length INTEGER NOT NULL CHECK (byte_length > 0),
  mime_type TEXT NOT NULL CHECK (mime_type IN ('application/pdf', 'audio/mpeg')),
  verified_at INTEGER NOT NULL,
  deletion_generation INTEGER NOT NULL,
  PRIMARY KEY (revision_id, child_slot, kind),
  CHECK ((kind = 'audio_mp3' AND mime_type = 'audio/mpeg') OR (kind <> 'audio_mp3' AND mime_type = 'application/pdf'))
);
CREATE TABLE artifact_manifests (
  revision_id TEXT PRIMARY KEY REFERENCES revisions(id),
  manifest_hash TEXT NOT NULL CHECK (length(manifest_hash) = 64),
  asset_count INTEGER NOT NULL CHECK (asset_count > 0),
  access_verified_at INTEGER NOT NULL,
  published_at INTEGER NOT NULL,
  deletion_generation INTEGER NOT NULL
);

CREATE TABLE refund_obligations (
  order_id TEXT PRIMARY KEY REFERENCES orders(id),
  reason TEXT NOT NULL CHECK (reason IN ('deadline_missed', 'setup_access_failure', 'terminal_failure', 'statutory_cancellation')),
  evidence_ref TEXT NOT NULL,
  amount_minor INTEGER NOT NULL CHECK (amount_minor > 0),
  currency TEXT NOT NULL,
  payment_ref TEXT NOT NULL,
  idempotency_key TEXT NOT NULL UNIQUE,
  provider_ref TEXT UNIQUE,
  state TEXT NOT NULL CHECK (state IN ('eligible', 'requested', 'pending', 'succeeded', 'failed')),
  outcome_unknown INTEGER NOT NULL DEFAULT 0 CHECK (outcome_unknown IN (0, 1)),
  lease_token TEXT,
  lease_until INTEGER,
  attempts INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  succeeded_at INTEGER,
  CHECK ((lease_token IS NULL) = (lease_until IS NULL)),
  CHECK ((state = 'succeeded') = (succeeded_at IS NOT NULL))
);
CREATE INDEX refunds_reconcile ON refund_obligations(state, outcome_unknown, updated_at, order_id);

CREATE TABLE deletion_intents (
  id TEXT PRIMARY KEY,
  order_id TEXT NOT NULL REFERENCES orders(id),
  scope TEXT NOT NULL CHECK (scope IN ('draft', 'content')),
  draft_version INTEGER,
  external_manifest_ref TEXT NOT NULL,
  generation INTEGER NOT NULL,
  state TEXT NOT NULL CHECK (state IN ('pending', 'completed')),
  created_at INTEGER NOT NULL,
  completed_at INTEGER,
  UNIQUE (order_id, generation)
);
CREATE UNIQUE INDEX deletion_one_active ON deletion_intents(order_id) WHERE state = 'pending';

CREATE TABLE ledger_events (
  event_key TEXT PRIMARY KEY,
  order_id TEXT NOT NULL REFERENCES orders(id),
  revision_id TEXT REFERENCES revisions(id),
  kind TEXT NOT NULL,
  occurred_at INTEGER NOT NULL
);
CREATE INDEX ledger_events_reporting ON ledger_events(occurred_at, event_key);

CREATE TRIGGER orders_immutable_purchase BEFORE UPDATE ON orders
WHEN NEW.id IS NOT OLD.id OR NEW.buyer_ref IS NOT OLD.buyer_ref OR NEW.amount_minor IS NOT OLD.amount_minor
  OR NEW.currency IS NOT OLD.currency OR NEW.policy_json IS NOT OLD.policy_json OR NEW.created_at IS NOT OLD.created_at
  OR (OLD.paid_at IS NOT NULL AND NEW.paid_at IS NOT OLD.paid_at)
  OR (OLD.payment_ref IS NOT NULL AND NEW.payment_ref IS NOT OLD.payment_ref)
  OR (OLD.initial_ready_at IS NOT NULL AND NEW.initial_ready_at IS NOT OLD.initial_ready_at)
  OR (OLD.stop_billable_at IS NOT NULL AND NEW.stop_billable_at IS NOT OLD.stop_billable_at)
  OR NEW.credited_minor < OLD.credited_minor OR NEW.deletion_generation < OLD.deletion_generation
BEGIN SELECT RAISE(ABORT, 'immutable_order_fact'); END;

CREATE TRIGGER revisions_immutable_submission BEFORE UPDATE ON revisions
WHEN NEW.id IS NOT OLD.id OR NEW.order_id IS NOT OLD.order_id OR NEW.sequence IS NOT OLD.sequence
  OR NEW.submission_key IS NOT OLD.submission_key OR NEW.purpose IS NOT OLD.purpose
  OR NEW.source_draft_version IS NOT OLD.source_draft_version OR NEW.child_count IS NOT OLD.child_count
  OR NEW.authority_ref IS NOT OLD.authority_ref OR NEW.repair_evidence_ref IS NOT OLD.repair_evidence_ref
  OR NEW.source_revision_id IS NOT OLD.source_revision_id
  OR NEW.recipe_version IS NOT OLD.recipe_version OR NEW.workflow_id IS NOT OLD.workflow_id
  OR NEW.submitted_at IS NOT OLD.submitted_at OR NEW.deadline_at IS NOT OLD.deadline_at
  OR NEW.deletion_generation IS NOT OLD.deletion_generation
  OR (OLD.ready_at IS NOT NULL AND NEW.ready_at IS NOT OLD.ready_at)
  OR (OLD.terminal_at IS NOT NULL AND NEW.terminal_at IS NOT OLD.terminal_at)
  OR (OLD.terminal_reason IS NOT NULL AND NEW.terminal_reason IS NOT OLD.terminal_reason)
  OR ((NEW.payload_json IS NOT OLD.payload_json OR NEW.payload_hash IS NOT OLD.payload_hash)
      AND NOT (NEW.payload_json IS NULL AND NEW.payload_hash IS NULL
        AND EXISTS (SELECT 1 FROM orders WHERE id = OLD.order_id AND content_state = 'deleting' AND deletion_generation > OLD.deletion_generation)))
BEGIN SELECT RAISE(ABORT, 'immutable_revision_fact'); END;

CREATE TRIGGER refund_immutable_obligation BEFORE UPDATE ON refund_obligations
WHEN NEW.order_id IS NOT OLD.order_id OR NEW.reason IS NOT OLD.reason OR NEW.evidence_ref IS NOT OLD.evidence_ref
  OR NEW.amount_minor IS NOT OLD.amount_minor OR NEW.currency IS NOT OLD.currency OR NEW.payment_ref IS NOT OLD.payment_ref
  OR NEW.idempotency_key IS NOT OLD.idempotency_key OR NEW.created_at IS NOT OLD.created_at
  OR (OLD.provider_ref IS NOT NULL AND NEW.provider_ref IS NOT OLD.provider_ref)
  OR (OLD.state = 'succeeded' AND (NEW.state <> 'succeeded' OR NEW.succeeded_at IS NOT OLD.succeeded_at))
BEGIN SELECT RAISE(ABORT, 'immutable_refund_fact'); END;
