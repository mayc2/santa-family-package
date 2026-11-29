-- Adult authority evidence contains no child details and grants no account access.
CREATE TABLE IF NOT EXISTS authority_evidence (
  id TEXT PRIMARY KEY,
  order_id TEXT NOT NULL REFERENCES orders(id),
  actor_session_id TEXT NOT NULL,
  actor_role TEXT NOT NULL CHECK (actor_role IN ('purchaser', 'checkout', 'helper')),
  policy_version TEXT NOT NULL,
  method TEXT NOT NULL CHECK (method IN ('synthetic-fixture', 'approved-adult-assertion')),
  approval_ref TEXT NOT NULL,
  notice_hash TEXT NOT NULL,
  deletion_generation INTEGER NOT NULL CHECK (deletion_generation >= 0),
  recorded_at INTEGER NOT NULL CHECK (recorded_at >= 0),
  expires_at INTEGER NOT NULL CHECK (expires_at > recorded_at),
  revoked_at INTEGER
);
CREATE INDEX IF NOT EXISTS authority_actor_order ON authority_evidence(order_id, actor_session_id, expires_at);

-- Keep authority evidence and child data in the same deletion generation even
-- if revocation/deletion races with the HTTP handler after its initial checks.
CREATE TRIGGER IF NOT EXISTS draft_authority_insert
BEFORE INSERT ON drafts WHEN NEW.authority_ref LIKE 'authority:%'
BEGIN
  SELECT CASE WHEN NOT EXISTS (
    SELECT 1 FROM authority_evidence e JOIN identity_sessions s ON s.id = e.actor_session_id
      JOIN identity_principals p ON p.buyer_ref = s.buyer_ref JOIN orders o ON o.id = e.order_id
      WHERE e.id = NEW.authority_ref AND e.order_id = NEW.order_id AND e.deletion_generation = NEW.deletion_generation
      AND e.revoked_at IS NULL AND e.recorded_at <= NEW.saved_at AND e.expires_at > NEW.saved_at
      AND s.role = e.actor_role AND s.audience = 'adult' AND s.revoked_at IS NULL
      AND s.expires_at > NEW.saved_at AND s.idle_expires_at > NEW.saved_at
      AND p.auth_epoch = s.subject_epoch AND s.buyer_ref = o.buyer_ref
      AND (s.role = 'purchaser' OR s.order_id = NEW.order_id)
      AND (s.capability_id IS NULL OR EXISTS (
        SELECT 1 FROM identity_capabilities c WHERE c.id = s.capability_id
          AND c.capability_epoch = s.capability_epoch AND c.owner_epoch = s.subject_epoch
          AND c.owner_buyer_ref = s.buyer_ref AND c.order_id = s.order_id AND c.purpose = s.role
          AND c.revoked_at IS NULL AND c.expires_at > NEW.saved_at
      ))
  ) THEN RAISE(ABORT, 'authority_evidence_unavailable') END;
END;
CREATE TRIGGER IF NOT EXISTS draft_authority_update
BEFORE UPDATE OF authority_ref, payload_json ON drafts WHEN NEW.authority_ref LIKE 'authority:%'
BEGIN
  SELECT CASE WHEN NOT EXISTS (
    SELECT 1 FROM authority_evidence e JOIN identity_sessions s ON s.id = e.actor_session_id
      JOIN identity_principals p ON p.buyer_ref = s.buyer_ref JOIN orders o ON o.id = e.order_id
      WHERE e.id = NEW.authority_ref AND e.order_id = NEW.order_id AND e.deletion_generation = NEW.deletion_generation
      AND e.revoked_at IS NULL AND e.recorded_at <= NEW.saved_at AND e.expires_at > NEW.saved_at
      AND s.role = e.actor_role AND s.audience = 'adult' AND s.revoked_at IS NULL
      AND s.expires_at > NEW.saved_at AND s.idle_expires_at > NEW.saved_at
      AND p.auth_epoch = s.subject_epoch AND s.buyer_ref = o.buyer_ref
      AND (s.role = 'purchaser' OR s.order_id = NEW.order_id)
      AND (s.capability_id IS NULL OR EXISTS (
        SELECT 1 FROM identity_capabilities c WHERE c.id = s.capability_id
          AND c.capability_epoch = s.capability_epoch AND c.owner_epoch = s.subject_epoch
          AND c.owner_buyer_ref = s.buyer_ref AND c.order_id = s.order_id AND c.purpose = s.role
          AND c.revoked_at IS NULL AND c.expires_at > NEW.saved_at
      ))
  ) THEN RAISE(ABORT, 'authority_evidence_unavailable') END;
END;
