import { IdentityCrypto, normalizeAdultEmail, validOpaqueInput } from "./crypto";
import {
  SYNTHETIC_IDENTITY_POLICY,
  type CapabilityGrant, type CapabilityPurpose, type IdentityAudience, type IdentityEvent,
  type IdentityOptions, type IdentityPolicy, type IdentityPrincipal, type MutationCredentials, type SessionGrant,
} from "./types";

export * from "./types";
export * from "./operator";

type Db = D1DatabaseSession;
type BindValue = string | number | null;
interface PrincipalRow { buyer_ref: string; auth_epoch: number }
interface ChallengeRow {
  id: string; subject_hash: string; buyer_ref: string | null; subject_epoch: number | null;
  code_hash: string; expires_at: number; attempts: number; max_attempts: number;
}
interface CapabilityRow {
  id: string; purpose: CapabilityPurpose; order_id: string; owner_buyer_ref: string;
  owner_epoch: number; capability_epoch: number; expires_at: number;
}
interface SessionRow {
  id: string; token_hash: string; csrf_hash: string; role: "purchaser" | "checkout" | "helper" | "viewer";
  audience: IdentityAudience; buyer_ref: string; subject_epoch: number; order_id: string | null;
  capability_id: string | null; capability_epoch: number | null; created_at: number;
  last_seen_at: number; idle_expires_at: number; expires_at: number;
}
interface SessionMaterial { token: string; csrfToken: string; row: SessionRow }

const SESSION_COLUMNS = "id, token_hash, csrf_hash, role, audience, buyer_ref, subject_epoch, order_id, capability_id, capability_epoch, created_at, last_seen_at, idle_expires_at, expires_at";
const MUTATION_METHODS = new Set(["POST", "PUT", "PATCH", "DELETE"]);
const TOKEN_PATTERN = /^[0-9a-f]{64}$/;

function sessionValues(row: SessionRow): BindValue[] {
  return [row.id, row.token_hash, row.csrf_hash, row.role, row.audience, row.buyer_ref,
    row.subject_epoch, row.order_id, row.capability_id, row.capability_epoch,
    row.created_at, row.last_seen_at, row.idle_expires_at, row.expires_at];
}

function toPrincipal(row: SessionRow): IdentityPrincipal | null {
  const common = { sessionId: row.id, expiresAt: row.expires_at };
  if (row.role === "purchaser") return { ...common, role: "purchaser", buyerRef: row.buyer_ref };
  if (!row.order_id) return null;
  if (row.role === "checkout") return { ...common, role: "checkout", orderId: row.order_id };
  if (!row.capability_id) return null;
  return { ...common, role: row.role, orderId: row.order_id, capabilityId: row.capability_id };
}

function originConfiguration(origin: string, mode: IdentityOptions["mode"]): string {
  const url = new URL(origin);
  const local = url.protocol === "http:" && ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname);
  if (url.origin !== origin || url.username || url.password || (url.protocol !== "https:" && !(mode === "synthetic" && local))) {
    throw new Error("identity_origin_configuration_invalid");
  }
  return origin;
}

/** All credentials and ownership callbacks are server-only; no method is an HTTP route. */
export class IdentityService {
  private readonly crypto: IdentityCrypto;
  private readonly policy: IdentityPolicy;
  private readonly origins: Readonly<{ adult: string; viewer: string }>;

  constructor(private readonly options: IdentityOptions) {
    if (!["synthetic", "production"].includes(options.mode) || typeof options.otpEligibility !== "function"
      || typeof options.orderOwnership !== "function") throw new Error("identity_configuration_invalid");
    if (options.mode === "production" && (!options.policy || options.mail.mode !== "approved")) {
      throw new Error("identity_production_configuration_required");
    }
    this.crypto = new IdentityCrypto(options.pepper);
    this.policy = Object.freeze({ ...(options.policy ?? SYNTHETIC_IDENTITY_POLICY) });
    for (const key of Object.keys(SYNTHETIC_IDENTITY_POLICY) as (keyof IdentityPolicy)[]) {
      const value = this.policy[key];
      if (!Number.isSafeInteger(value) || value <= 0 || value > 90 * 24 * 60 * 60_000) throw new Error("identity_policy_invalid");
    }
    this.origins = Object.freeze({
      adult: originConfiguration(options.origins.adult, options.mode),
      viewer: originConfiguration(options.origins.viewer, options.mode),
    });
    if (this.origins.adult === this.origins.viewer) throw new Error("identity_origins_must_be_distinct");
  }

  private now(): number {
    const value = (this.options.clock ?? Date.now)();
    if (!Number.isSafeInteger(value) || value < 0 || value > Number.MAX_SAFE_INTEGER - 90 * 24 * 60 * 60_000) {
      throw new Error("identity_clock_invalid");
    }
    return value;
  }

  private db(): Db { return this.options.db.withSession("first-primary"); }

  private emit(stage: IdentityEvent["stage"], outcome: IdentityEvent["outcome"]): void {
    try { this.options.telemetry?.({ stage, outcome }); } catch { /* Identity outcomes do not depend on telemetry. */ }
  }

  private allowedOrigin(origin: string | null, audience: IdentityAudience): boolean {
    return origin === this.origins[audience];
  }

  private async limited(db: Db, purpose: string, identity: string, client: string, windowMs: number, limits: readonly [number, number, number]): Promise<boolean> {
    const now = this.now();
    const window = Math.floor(now / windowMs);
    const values = [identity, client, "global"];
    const statements = await Promise.all(values.map(async (value, index) => {
      const key = await this.crypto.hash("rate", JSON.stringify([purpose, index, value, window]));
      return db.prepare(`INSERT INTO identity_rate_limits(bucket_key, count, max_count, expires_at)
        VALUES (?, 1, ?, ?) ON CONFLICT(bucket_key) DO UPDATE SET count = count + 1
        WHERE count < max_count`).bind(key, limits[index]!, (window + 1) * windowMs);
    }));
    const result = await db.batch(statements);
    // A denied bucket can still consume another bucket's allowance; this is deliberately conservative.
    return result.every(item => item.meta.changes === 1);
  }

  /** Trusted checkout preparation only. Email lookup creates no authenticated grant. */
  async resolveBuyerRef(email: string): Promise<string | null> {
    const normalized = normalizeAdultEmail(email);
    if (!normalized) return null;
    const db = this.db();
    const emailHash = await this.crypto.hash("email", normalized);
    await db.prepare(`INSERT INTO identity_principals(buyer_ref, email_hash, created_at)
      VALUES (?, ?, ?) ON CONFLICT(email_hash) DO NOTHING`).bind(crypto.randomUUID(), emailHash, this.now()).run();
    const row = await db.prepare("SELECT buyer_ref FROM identity_principals WHERE email_hash = ?").bind(emailHash).first<{ buyer_ref: string }>();
    return row?.buyer_ref ?? null;
  }

  /** Same response for unknown, ineligible, throttled, or accepted addresses. The code goes only to the transport. */
  async requestOtp(input: { email: string; clientKey: string; origin: string | null; method: string }): Promise<{ status: "accepted"; challengeId: string; expiresAt: number }> {
    const challengeId = crypto.randomUUID();
    const now = this.now();
    const result = { status: "accepted" as const, challengeId, expiresAt: now + this.policy.otpTtlMs };
    const email = normalizeAdultEmail(input.email);
    if (!email || !validOpaqueInput(input.clientKey) || input.method !== "POST" || !this.allowedOrigin(input.origin, "adult")) return result;
    const subjectHash = await this.crypto.hash("email", email);
    const db = this.db();
    if (!await this.limited(db, "otp-request", subjectHash, input.clientKey, this.policy.requestWindowMs,
      [this.policy.requestsPerIdentity, this.policy.requestsPerClient, this.policy.requestsGlobal])) {
      this.emit("otp.request", "denied");
      return result;
    }
    const principal = await db.prepare("SELECT buyer_ref, auth_epoch FROM identity_principals WHERE email_hash = ?").bind(subjectHash).first<PrincipalRow>();
    let eligible = false;
    if (principal) {
      try { eligible = await this.options.otpEligibility(principal.buyer_ref); } catch { this.emit("otp.request", "unavailable"); }
    }
    const code = this.crypto.otp();
    const codeHash = await this.crypto.hash("otp", JSON.stringify([challengeId, subjectHash, code]));
    await db.prepare(`INSERT INTO identity_otp_challenges
      (id, subject_hash, buyer_ref, subject_epoch, code_hash, created_at, expires_at, max_attempts)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?)`).bind(challengeId, subjectHash, eligible ? principal!.buyer_ref : null,
        eligible ? principal!.auth_epoch : null, codeHash, now, result.expiresAt, this.policy.otpMaxAttempts).run();
    if (eligible) {
      try { await this.options.mail.sendOtp({ email, code, challengeId, expiresAt: result.expiresAt }); }
      catch { this.emit("otp.request", "unavailable"); }
    }
    this.emit("otp.request", "accepted");
    return result;
  }

  async verifyOtp(input: { challengeId: string; code: string; clientKey: string; origin: string | null; method: string }): Promise<SessionGrant | null> {
    if (!validOpaqueInput(input.challengeId) || !validOpaqueInput(input.code, 64) || !validOpaqueInput(input.clientKey)
      || input.method !== "POST" || !this.allowedOrigin(input.origin, "adult")) return null;
    const db = this.db();
    const existing = await db.prepare("SELECT subject_hash FROM identity_otp_challenges WHERE id = ?").bind(input.challengeId).first<{ subject_hash: string }>();
    const identity = existing?.subject_hash ?? await this.crypto.hash("unknown-challenge", input.challengeId);
    if (!await this.limited(db, "otp-verify", identity, input.clientKey, this.policy.verifyWindowMs,
      [this.policy.verifiesPerIdentity, this.policy.verifiesPerClient, this.policy.verifiesGlobal])) {
      this.emit("otp.verify", "denied");
      return null;
    }
    const challenge = await db.prepare(`UPDATE identity_otp_challenges SET attempts = attempts + 1
      WHERE id = ? AND consumed_at IS NULL AND expires_at > ? AND attempts < max_attempts
      AND buyer_ref IS NOT NULL RETURNING *`).bind(input.challengeId, this.now()).first<ChallengeRow>();
    if (!challenge || !await this.crypto.verify("otp", JSON.stringify([challenge.id, challenge.subject_hash, input.code]), challenge.code_hash)) {
      this.emit("otp.verify", "denied");
      return null;
    }
    const now = this.now();
    const consumeId = crypto.randomUUID();
    const material = await this.material({ role: "purchaser", buyerRef: challenge.buyer_ref!, epoch: challenge.subject_epoch!, now });
    const commitAt = this.now();
    const results = await db.batch([
      db.prepare(`UPDATE identity_otp_challenges SET consumed_at = ?, consumption_id = ?
        WHERE id = ? AND consumed_at IS NULL AND expires_at > ? AND buyer_ref IS NOT NULL
        AND EXISTS (SELECT 1 FROM identity_principals p WHERE p.buyer_ref = identity_otp_challenges.buyer_ref
          AND p.auth_epoch = identity_otp_challenges.subject_epoch)`)
        .bind(commitAt, consumeId, challenge.id, commitAt),
      this.insertSession(db, material.row,
        "EXISTS (SELECT 1 FROM identity_otp_challenges WHERE id = ? AND consumption_id = ?)", [challenge.id, consumeId]),
    ]);
    if (results[0]?.meta.changes !== 1 || results[1]?.meta.changes !== 1) {
      this.emit("otp.verify", "denied");
      return null;
    }
    this.emit("otp.verify", "accepted");
    return this.grant(material);
  }

  private async material(input: {
    role: SessionRow["role"]; buyerRef: string; epoch: number; now: number; orderId?: string;
    capability?: CapabilityRow; token?: string; resourceExpiresAt?: number;
  }): Promise<SessionMaterial> {
    const token = input.token ?? this.crypto.token();
    const tokenHash = await this.crypto.hash("session", token);
    const csrfToken = await this.crypto.hash("csrf-token", token);
    const csrfHash = await this.crypto.hash("csrf", csrfToken);
    const duration = input.role === "purchaser" ? this.policy.sessionAbsoluteMs : input.role === "checkout"
      ? this.policy.checkoutAbsoluteMs : input.role === "helper" ? this.policy.helperAbsoluteMs : this.policy.viewerAbsoluteMs;
    const expiresAt = Math.min(input.now + duration, input.resourceExpiresAt ?? Number.MAX_SAFE_INTEGER);
    return { token, csrfToken, row: {
      id: crypto.randomUUID(), token_hash: tokenHash, csrf_hash: csrfHash, role: input.role,
      audience: input.role === "viewer" ? "viewer" : "adult", buyer_ref: input.buyerRef, subject_epoch: input.epoch,
      order_id: input.orderId ?? null, capability_id: input.capability?.id ?? null,
      capability_epoch: input.capability?.capability_epoch ?? null, created_at: input.now, last_seen_at: input.now,
      idle_expires_at: Math.min(expiresAt, input.now + this.policy.sessionIdleMs), expires_at: expiresAt,
    } };
  }

  private insertSession(db: Db, row: SessionRow, condition: string, bindings: BindValue[]): D1PreparedStatement {
    return db.prepare(`INSERT INTO identity_sessions (${SESSION_COLUMNS})
      SELECT ${sessionValues(row).map(() => "?").join(",")} WHERE ${condition}
      ON CONFLICT(token_hash) DO NOTHING`).bind(...sessionValues(row), ...bindings);
  }

  private grant(material: SessionMaterial): SessionGrant | null {
    const principal = toPrincipal(material.row);
    return principal ? { token: material.token, csrfToken: material.csrfToken, principal, expiresAt: material.row.expires_at } : null;
  }

  /**
   * INTERNAL ONLY: call after verified payment and successful browser-bound nonce
   * claim. The stable claimToken repairs a crash between ledger claim and session
   * insert. Never expose this mint operation as an unauthenticated route or RPC.
   */
  async mintCheckoutSession(input: { orderId: string; buyerRef: string; claimToken: string }): Promise<SessionGrant | null> {
    if (![input.orderId, input.buyerRef, input.claimToken].every(value => validOpaqueInput(value))
      || !await this.options.orderOwnership(input.orderId, input.buyerRef)) return null;
    const db = this.db();
    const now = this.now();
    await db.prepare("INSERT INTO identity_principals(buyer_ref, created_at) VALUES (?, ?) ON CONFLICT(buyer_ref) DO NOTHING")
      .bind(input.buyerRef, now).run();
    const owner = await db.prepare("SELECT buyer_ref, auth_epoch FROM identity_principals WHERE buyer_ref = ?").bind(input.buyerRef).first<PrincipalRow>();
    if (!owner) return null;
    const token = await this.crypto.hash("checkout-session", JSON.stringify([input.orderId, input.buyerRef, input.claimToken]));
    const material = await this.material({ role: "checkout", buyerRef: input.buyerRef, orderId: input.orderId, epoch: owner.auth_epoch, now, token });
    await this.insertSession(db, material.row,
      `EXISTS (SELECT 1 FROM identity_principals WHERE buyer_ref = ? AND auth_epoch = ?)
        AND EXISTS (SELECT 1 FROM orders o JOIN checkout_reservations c ON c.order_id = o.id
          WHERE o.id = ? AND o.buyer_ref = ? AND o.payment_state = 'paid' AND o.payment_ref IS NOT NULL
          AND c.return_claim_token = ? AND c.return_claimed_at IS NOT NULL)`,
      [input.buyerRef, owner.auth_epoch, input.orderId, input.buyerRef, input.claimToken]).run();
    const row = await this.authenticateRow({ token, audience: "adult" });
    if (!row || row.role !== "checkout" || row.order_id !== input.orderId) return null;
    return this.grant({ ...material, row });
  }

  private async authenticateRow(input: { token: string; audience: IdentityAudience }): Promise<SessionRow | null> {
    if (!TOKEN_PATTERN.test(input.token) || !["adult", "viewer"].includes(input.audience)) return null;
    const tokenHash = await this.crypto.hash("session", input.token);
    const now = this.now();
    const row = await this.db().prepare(`UPDATE identity_sessions
      SET last_seen_at = ?, idle_expires_at = MIN(expires_at, ?)
      WHERE token_hash = ? AND audience = ? AND revoked_at IS NULL AND expires_at > ? AND idle_expires_at > ?
      AND EXISTS (SELECT 1 FROM identity_principals p WHERE p.buyer_ref = identity_sessions.buyer_ref
        AND p.auth_epoch = identity_sessions.subject_epoch)
      AND (capability_id IS NULL OR EXISTS (SELECT 1 FROM identity_capabilities c
        WHERE c.id = identity_sessions.capability_id AND c.capability_epoch = identity_sessions.capability_epoch
        AND c.owner_buyer_ref = identity_sessions.buyer_ref AND c.owner_epoch = identity_sessions.subject_epoch
        AND c.order_id = identity_sessions.order_id AND c.purpose = identity_sessions.role
        AND c.revoked_at IS NULL AND c.expires_at > ?)) RETURNING *`)
      .bind(now, now + this.policy.sessionIdleMs, tokenHash, input.audience, now, now, now).first<SessionRow>();
    this.emit("session.authenticate", row ? "accepted" : "denied");
    return row;
  }

  async authenticateSession(input: { token: string; audience: IdentityAudience }): Promise<IdentityPrincipal | null> {
    const row = await this.authenticateRow(input);
    return row ? toPrincipal(row) : null;
  }

  /** Return a session-bound token for a same-origin authenticated portal response. */
  async csrfForSession(input: { token: string; audience: IdentityAudience; origin: string | null }): Promise<string | null> {
    if (!this.allowedOrigin(input.origin, input.audience) || !await this.authenticateRow(input)) return null;
    return this.crypto.hash("csrf-token", input.token);
  }

  private async mutationRow(input: MutationCredentials): Promise<SessionRow | null> {
    if (input.audience !== "adult" || !MUTATION_METHODS.has(input.method) || !this.allowedOrigin(input.origin, input.audience)
      || !input.csrfToken || !TOKEN_PATTERN.test(input.csrfToken)) return null;
    const row = await this.authenticateRow(input);
    if (!row || row.role === "viewer" || !await this.crypto.verify("csrf", input.csrfToken, row.csrf_hash)) return null;
    return row;
  }

  async authorizeMutation(input: MutationCredentials): Promise<IdentityPrincipal | null> {
    const row = await this.mutationRow(input);
    return row ? toPrincipal(row) : null;
  }

  private async controlsOrder(row: SessionRow, orderId: string): Promise<boolean> {
    if (row.role !== "purchaser" && !(row.role === "checkout" && row.order_id === orderId)) return false;
    return this.options.orderOwnership(orderId, row.buyer_ref);
  }

  async createCapability(input: MutationCredentials & { orderId: string; purpose: CapabilityPurpose; resourceExpiresAt?: number }): Promise<CapabilityGrant | null> {
    if (!validOpaqueInput(input.orderId) || !["helper", "viewer"].includes(input.purpose)) return null;
    const row = await this.mutationRow(input);
    if (!row || !await this.controlsOrder(row, input.orderId)) return null;
    const now = this.now();
    if (input.resourceExpiresAt !== undefined && (!Number.isSafeInteger(input.resourceExpiresAt) || input.resourceExpiresAt <= now)) return null;
    const token = this.crypto.token();
    const tokenHash = await this.crypto.hash("capability", token);
    const id = crypto.randomUUID();
    const expiresAt = Math.min(now + (input.purpose === "helper" ? this.policy.helperCapabilityMs : this.policy.viewerCapabilityMs), input.resourceExpiresAt ?? Number.MAX_SAFE_INTEGER);
    const commitAt = this.now();
    if (expiresAt <= commitAt) return null;
    const result = await this.db().prepare(`INSERT INTO identity_capabilities
      (id, token_hash, purpose, order_id, owner_buyer_ref, owner_epoch, created_at, expires_at, max_redemptions)
      SELECT ?, ?, ?, ?, ?, ?, ?, ?, ? WHERE EXISTS (SELECT 1 FROM identity_principals WHERE buyer_ref = ? AND auth_epoch = ?)
      AND EXISTS (SELECT 1 FROM identity_sessions WHERE id = ? AND revoked_at IS NULL AND expires_at > ?)`)
      .bind(id, tokenHash, input.purpose, input.orderId, row.buyer_ref, row.subject_epoch, now, expiresAt,
        input.purpose === "helper" ? 1 : this.policy.viewerMaxRedemptions, row.buyer_ref, row.subject_epoch, row.id, commitAt).run();
    if (result.meta.changes !== 1) return null;
    this.emit("capability.create", "accepted");
    return { capabilityId: id, token, purpose: input.purpose, expiresAt };
  }

  private async capability(token: string, purpose?: CapabilityPurpose): Promise<CapabilityRow | null> {
    if (!TOKEN_PATTERN.test(token)) return null;
    const hash = await this.crypto.hash("capability", token);
    return this.db().prepare(`SELECT c.* FROM identity_capabilities c JOIN identity_principals p ON p.buyer_ref = c.owner_buyer_ref
      WHERE c.token_hash = ? AND c.revoked_at IS NULL AND c.expires_at > ? AND p.auth_epoch = c.owner_epoch
      AND (? IS NULL OR c.purpose = ?)`)
      .bind(hash, this.now(), purpose ?? null, purpose ?? null).first<CapabilityRow>();
  }

  /** Read-only preview: no claims, sessions, attempt counters, or child/order details. */
  async inspectCapability(token: string): Promise<{ purpose: CapabilityPurpose; expiresAt: number } | null> {
    const row = await this.capability(token);
    return row ? { purpose: row.purpose, expiresAt: row.expires_at } : null;
  }

  async claimHelper(input: { token: string; clientKey: string; origin: string | null; method: string }): Promise<SessionGrant | null> {
    return this.redeemCapability(input, "helper");
  }

  async redeemViewer(input: { token: string; clientKey: string; origin: string | null; method: string }): Promise<SessionGrant | null> {
    return this.redeemCapability(input, "viewer");
  }

  private async redeemCapability(input: { token: string; clientKey: string; origin: string | null; method: string }, purpose: CapabilityPurpose): Promise<SessionGrant | null> {
    const audience = purpose === "helper" ? "adult" : "viewer";
    if (input.method !== "POST" || !this.allowedOrigin(input.origin, audience) || !TOKEN_PATTERN.test(input.token) || !validOpaqueInput(input.clientKey)) return null;
    const db = this.db();
    const tokenHash = await this.crypto.hash("capability", input.token);
    if (!await this.limited(db, "capability-redeem", tokenHash, input.clientKey, this.policy.redeemWindowMs,
      [this.policy.redeemsPerCapability, this.policy.redeemsPerClient, this.policy.redeemsGlobal])) return null;
    const capability = await this.capability(input.token, purpose);
    if (!capability) return null;
    const now = this.now();
    const claimId = crypto.randomUUID();
    const material = await this.material({ role: purpose, buyerRef: capability.owner_buyer_ref, epoch: capability.owner_epoch,
      orderId: capability.order_id, capability, resourceExpiresAt: capability.expires_at, now });
    const commitAt = this.now();
    const results = await db.batch([
      db.prepare(`UPDATE identity_capabilities SET claimed_at = ?, claim_id = ?, redeem_count = redeem_count + 1
        WHERE id = ? AND purpose = ? AND revoked_at IS NULL AND expires_at > ? AND redeem_count < max_redemptions
        AND (? = 'viewer' OR claimed_at IS NULL)
        AND EXISTS (SELECT 1 FROM identity_principals p WHERE p.buyer_ref = identity_capabilities.owner_buyer_ref
          AND p.auth_epoch = identity_capabilities.owner_epoch)`)
        .bind(commitAt, claimId, capability.id, purpose, commitAt, purpose),
      this.insertSession(db, material.row, "EXISTS (SELECT 1 FROM identity_capabilities WHERE id = ? AND claim_id = ? AND revoked_at IS NULL)", [capability.id, claimId]),
    ]);
    if (results[0]?.meta.changes !== 1 || results[1]?.meta.changes !== 1) {
      this.emit("capability.redeem", "denied");
      return null;
    }
    this.emit("capability.redeem", "accepted");
    return this.grant(material);
  }

  async revokeCapability(input: MutationCredentials & { capabilityId: string }): Promise<boolean> {
    if (!validOpaqueInput(input.capabilityId)) return false;
    const row = await this.mutationRow(input);
    if (!row) return false;
    const db = this.db();
    const cap = await db.prepare("SELECT order_id FROM identity_capabilities WHERE id = ?").bind(input.capabilityId).first<{ order_id: string }>();
    if (!cap || !await this.controlsOrder(row, cap.order_id)) return false;
    const now = this.now();
    const result = await db.prepare(`UPDATE identity_capabilities SET revoked_at = ?, capability_epoch = capability_epoch + 1
      WHERE id = ? AND owner_buyer_ref = ? AND revoked_at IS NULL
      AND EXISTS (SELECT 1 FROM identity_sessions WHERE id = ? AND revoked_at IS NULL AND expires_at > ?)
      AND EXISTS (SELECT 1 FROM identity_principals WHERE buyer_ref = ? AND auth_epoch = ?)`)
      .bind(now, input.capabilityId, row.buyer_ref, row.id, now, row.buyer_ref, row.subject_epoch).run();
    this.emit("capability.revoke", result.meta.changes === 1 ? "accepted" : "denied");
    return result.meta.changes === 1;
  }

  async signOut(input: MutationCredentials): Promise<boolean> {
    const row = await this.mutationRow(input);
    if (!row) return false;
    const result = await this.db().prepare("UPDATE identity_sessions SET revoked_at = ? WHERE id = ? AND revoked_at IS NULL").bind(this.now(), row.id).run();
    this.emit("session.revoke", result.meta.changes === 1 ? "accepted" : "denied");
    return result.meta.changes === 1;
  }

  /** Mailbox-authenticated purchaser only; also invalidates derived capabilities and older OTPs. */
  async revokeAllBuyerSessions(input: MutationCredentials): Promise<boolean> {
    const row = await this.mutationRow(input);
    if (!row || row.role !== "purchaser") return false;
    const result = await this.db().prepare(`UPDATE identity_principals SET auth_epoch = auth_epoch + 1
      WHERE buyer_ref = ? AND auth_epoch = ? AND EXISTS (SELECT 1 FROM identity_sessions WHERE id = ? AND revoked_at IS NULL AND expires_at > ?)`)
      .bind(row.buyer_ref, row.subject_epoch, row.id, this.now()).run();
    this.emit("session.revoke", result.meta.changes === 1 ? "accepted" : "denied");
    return result.meta.changes === 1;
  }

  /** Internal maintenance only. Preserves account mappings and all paid order records. */
  async pruneExpiredCredentials(): Promise<{ removed: number }> {
    const now = this.now();
    const db = this.db();
    const results = await db.batch([
      db.prepare(`DELETE FROM identity_sessions WHERE expires_at <= ? OR idle_expires_at <= ? OR revoked_at IS NOT NULL
        OR EXISTS (SELECT 1 FROM identity_principals p WHERE p.buyer_ref = identity_sessions.buyer_ref AND p.auth_epoch <> identity_sessions.subject_epoch)
        OR EXISTS (SELECT 1 FROM identity_capabilities c WHERE c.id = identity_sessions.capability_id AND (c.revoked_at IS NOT NULL OR c.expires_at <= ?))`)
        .bind(now, now, now),
      db.prepare(`DELETE FROM identity_capabilities WHERE expires_at <= ? OR revoked_at IS NOT NULL
        OR EXISTS (SELECT 1 FROM identity_principals p WHERE p.buyer_ref = identity_capabilities.owner_buyer_ref AND p.auth_epoch <> identity_capabilities.owner_epoch)`)
        .bind(now),
      db.prepare(`DELETE FROM identity_otp_challenges WHERE expires_at <= ? OR consumed_at IS NOT NULL
        OR EXISTS (SELECT 1 FROM identity_principals p WHERE p.buyer_ref = identity_otp_challenges.buyer_ref AND p.auth_epoch <> identity_otp_challenges.subject_epoch)`)
        .bind(now),
      db.prepare("DELETE FROM identity_rate_limits WHERE expires_at <= ?").bind(now),
    ]);
    return { removed: results.reduce((total, result) => total + result.meta.changes, 0) };
  }
}
