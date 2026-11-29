import type { IdentityPrincipal } from "./types";
import { canAccessOrder } from "./types";
import type { OrderRecord } from "../domain/order-types";

export interface AuthorityPolicy {
  readonly version: string;
  readonly method: "synthetic-fixture" | "approved-adult-assertion";
  readonly approvalRef: string;
  readonly notice: string;
  readonly expiresInMs: number;
}
const REFERENCE = /^[A-Za-z0-9][A-Za-z0-9_.:-]{0,127}$/;

/** A configured method records the reviewed policy; code does not establish legal sufficiency. */
export function authorityPolicy(environment: object, mode: "synthetic" | "staging" | "production"): AuthorityPolicy | null {
  if (mode === "synthetic") return {
    version: "synthetic-authority-v1", method: "synthetic-fixture", approvalRef: "local-fixture-only",
    notice: "This is a local demonstration. Use fictional family details only. This confirmation is a fixture, not a real parental authority or consent check.",
    expiresInMs: 60 * 60_000,
  };
  try {
    const source: unknown = Reflect.get(environment, "AUTHORITY_POLICY");
    if (typeof source !== "string") return null;
    const value = JSON.parse(source) as Partial<AuthorityPolicy>;
    if (!value || typeof value !== "object" || value.method !== "approved-adult-assertion"
      || typeof value.version !== "string" || !REFERENCE.test(value.version)
      || typeof value.approvalRef !== "string" || !REFERENCE.test(value.approvalRef)
      || typeof value.notice !== "string" || value.notice.trim().length < 20 || value.notice.length > 4_000
      || /[\u0000-\u0008\u000b\u000c\u000e-\u001f]/.test(value.notice)
      || !Number.isSafeInteger(value.expiresInMs) || value.expiresInMs! < 60_000 || value.expiresInMs! > 24 * 60 * 60_000) return null;
    return value as AuthorityPolicy;
  } catch { return null; }
}

async function hash(value: string): Promise<string> {
  const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(value)));
  return Array.from(digest, byte => byte.toString(16).padStart(2, "0")).join("");
}

/** Caller supplies only an authenticated principal and server-owned order/policy. */
export class AuthorityEvidenceStore {
  constructor(private readonly db: D1Database, private readonly clock: () => number = Date.now) {}

  private now(): number {
    const value = this.clock();
    if (!Number.isSafeInteger(value) || value < 0) throw new Error("invalid_authority_clock");
    return value;
  }

  async current(order: OrderRecord, actor: IdentityPrincipal, policy: AuthorityPolicy): Promise<string | null> {
    if (!canAccessOrder(actor, order, "personalize") || actor.role === "viewer") return null;
    const now = this.now();
    const noticeHash = await hash(policy.notice);
    const row = await this.db.withSession("first-primary").prepare(`SELECT e.id FROM authority_evidence e JOIN orders o ON o.id = e.order_id
      WHERE e.order_id = ? AND e.actor_session_id = ? AND e.policy_version = ? AND e.method = ? AND e.approval_ref = ?
      AND e.notice_hash = ? AND e.deletion_generation = o.deletion_generation AND e.revoked_at IS NULL AND e.expires_at > ?
      AND o.payment_state = 'paid' AND o.payment_ref IS NOT NULL AND o.content_state = 'active'
      ORDER BY e.recorded_at DESC LIMIT 1`).bind(order.id, actor.sessionId, policy.version, policy.method, policy.approvalRef, noticeHash, now).first<{id: string}>();
    return row?.id ?? null;
  }

  async record(order: OrderRecord, actor: IdentityPrincipal, policy: AuthorityPolicy): Promise<string | null> {
    if (!canAccessOrder(actor, order, "personalize") || actor.role === "viewer") return null;
    const existing = await this.current(order,actor,policy);
    if (existing) return existing;
    const now = this.now();
    const expiresAt = Math.min(now + policy.expiresInMs, actor.expiresAt);
    if (!Number.isSafeInteger(expiresAt) || expiresAt <= now) return null;
    const noticeHash = await hash(policy.notice);
    const id = `authority:${await hash(JSON.stringify([order.id,actor.sessionId,policy.version,policy.method,policy.approvalRef,noticeHash,order.deletionGeneration,Math.floor(now/policy.expiresInMs)]))}`;
    const result = await this.db.withSession("first-primary").prepare(`INSERT OR IGNORE INTO authority_evidence
      (id,order_id,actor_session_id,actor_role,policy_version,method,approval_ref,notice_hash,deletion_generation,recorded_at,expires_at)
      SELECT ?,id,?,?,?,?,?,?,deletion_generation,?,? FROM orders WHERE id = ? AND deletion_generation = ?
      AND payment_state = 'paid' AND payment_ref IS NOT NULL AND content_state = 'active'
      AND EXISTS (SELECT 1 FROM identity_sessions s WHERE s.id = ? AND s.revoked_at IS NULL AND s.expires_at > ?)`)
      .bind(id, actor.sessionId, actor.role, policy.version, policy.method, policy.approvalRef, noticeHash, now, expiresAt,
        order.id, order.deletionGeneration, actor.sessionId, now).run();
    return result.meta.changes === 1 ? id : this.current(order,actor,policy);
  }
}
