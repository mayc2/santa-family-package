CREATE TABLE IF NOT EXISTS adult_contacts (
  buyer_ref TEXT PRIMARY KEY REFERENCES identity_principals(buyer_ref),
  schema_version INTEGER NOT NULL DEFAULT 1 CHECK (schema_version = 1),
  key_version TEXT,
  ciphertext TEXT,
  nonce TEXT,
  reminders_allowed INTEGER NOT NULL DEFAULT 1 CHECK (reminders_allowed IN (0, 1)),
  verified_at INTEGER,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  deleted_at INTEGER,
  CHECK ((ciphertext IS NULL) = (nonce IS NULL)),
  CHECK ((ciphertext IS NULL) = (key_version IS NULL)),
  CHECK ((deleted_at IS NULL AND ciphertext IS NOT NULL) OR (deleted_at IS NOT NULL AND ciphertext IS NULL))
);
CREATE INDEX IF NOT EXISTS adult_contacts_deletion ON adult_contacts(deleted_at, buyer_ref);
