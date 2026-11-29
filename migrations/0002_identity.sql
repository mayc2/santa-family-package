CREATE TABLE IF NOT EXISTS identity_principals (
  buyer_ref TEXT PRIMARY KEY,
  email_hash TEXT UNIQUE,
  auth_epoch INTEGER NOT NULL DEFAULT 0 CHECK (auth_epoch >= 0),
  created_at INTEGER NOT NULL CHECK (created_at >= 0)
);

CREATE TABLE IF NOT EXISTS identity_otp_challenges (
  id TEXT PRIMARY KEY,
  subject_hash TEXT NOT NULL,
  buyer_ref TEXT,
  subject_epoch INTEGER,
  code_hash TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  expires_at INTEGER NOT NULL CHECK (expires_at > created_at),
  attempts INTEGER NOT NULL DEFAULT 0 CHECK (attempts >= 0),
  max_attempts INTEGER NOT NULL CHECK (max_attempts > 0),
  consumed_at INTEGER,
  consumption_id TEXT,
  FOREIGN KEY (buyer_ref) REFERENCES identity_principals(buyer_ref)
);
CREATE INDEX IF NOT EXISTS identity_otp_expiry ON identity_otp_challenges(expires_at);

CREATE TABLE IF NOT EXISTS identity_capabilities (
  id TEXT PRIMARY KEY,
  token_hash TEXT NOT NULL UNIQUE,
  purpose TEXT NOT NULL CHECK (purpose IN ('helper', 'viewer')),
  order_id TEXT NOT NULL,
  owner_buyer_ref TEXT NOT NULL,
  owner_epoch INTEGER NOT NULL,
  capability_epoch INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL,
  expires_at INTEGER NOT NULL CHECK (expires_at > created_at),
  revoked_at INTEGER,
  claimed_at INTEGER,
  claim_id TEXT,
  redeem_count INTEGER NOT NULL DEFAULT 0 CHECK (redeem_count >= 0),
  max_redemptions INTEGER NOT NULL CHECK (max_redemptions > 0),
  FOREIGN KEY (order_id) REFERENCES orders(id),
  FOREIGN KEY (owner_buyer_ref) REFERENCES identity_principals(buyer_ref)
);
CREATE INDEX IF NOT EXISTS identity_capability_order ON identity_capabilities(order_id, purpose);
CREATE INDEX IF NOT EXISTS identity_capability_expiry ON identity_capabilities(expires_at);

CREATE TABLE IF NOT EXISTS identity_sessions (
  id TEXT PRIMARY KEY,
  token_hash TEXT NOT NULL UNIQUE,
  csrf_hash TEXT NOT NULL,
  role TEXT NOT NULL CHECK (role IN ('purchaser', 'checkout', 'helper', 'viewer')),
  audience TEXT NOT NULL CHECK (audience IN ('adult', 'viewer')),
  buyer_ref TEXT NOT NULL,
  subject_epoch INTEGER NOT NULL,
  order_id TEXT,
  capability_id TEXT,
  capability_epoch INTEGER,
  created_at INTEGER NOT NULL,
  last_seen_at INTEGER NOT NULL,
  idle_expires_at INTEGER NOT NULL,
  expires_at INTEGER NOT NULL CHECK (expires_at > created_at),
  revoked_at INTEGER,
  FOREIGN KEY (buyer_ref) REFERENCES identity_principals(buyer_ref),
  FOREIGN KEY (order_id) REFERENCES orders(id),
  FOREIGN KEY (capability_id) REFERENCES identity_capabilities(id),
  CHECK ((role = 'purchaser' AND order_id IS NULL AND capability_id IS NULL AND audience = 'adult')
    OR (role = 'checkout' AND order_id IS NOT NULL AND capability_id IS NULL AND audience = 'adult')
    OR (role = 'helper' AND order_id IS NOT NULL AND capability_id IS NOT NULL AND audience = 'adult')
    OR (role = 'viewer' AND order_id IS NOT NULL AND capability_id IS NOT NULL AND audience = 'viewer'))
);
CREATE INDEX IF NOT EXISTS identity_session_owner ON identity_sessions(buyer_ref);
CREATE INDEX IF NOT EXISTS identity_session_expiry ON identity_sessions(expires_at);
CREATE UNIQUE INDEX IF NOT EXISTS identity_helper_single_claim ON identity_sessions(capability_id) WHERE role = 'helper';

CREATE TABLE IF NOT EXISTS identity_rate_limits (
  bucket_key TEXT PRIMARY KEY,
  count INTEGER NOT NULL CHECK (count >= 1),
  max_count INTEGER NOT NULL CHECK (max_count >= 1),
  expires_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS identity_rate_expiry ON identity_rate_limits(expires_at);
