import { canonicalJson, digest, requireDigest, requireReference, requireSafeInteger, validateChecklist, validatePolicy } from "../domain/order-policy";
import type {
  ActionRecord, ArtifactRecord, CheckoutRecord, DeletionRecord, DraftRecord, FamilyChecklist, MutationResult, OrderPolicy,
  OrderRecord, ProviderAttemptRecord, RefundRecord, RevisionPurpose, RevisionRecord,
} from "../domain/order-types";

export interface LedgerObservation {
  readonly operation: "checkout" | "payment" | "draft" | "submission" | "action" | "provider" | "artifact" | "publication" | "refund" | "deletion";
  readonly outcome: "applied" | "duplicate" | "rejected" | "error";
}
export interface LedgerOptions { readonly observe?: (event: LedgerObservation) => void; }

const ORDER_COLUMNS = `id, buyer_ref AS buyerRef, amount_minor AS amountMinor, currency, policy_json AS policyJson,
  payment_state AS paymentState, personalization_state AS personalizationState, fulfillment_state AS fulfillmentState,
  refund_state AS refundState, dispute_state AS disputeState, payment_ref AS paymentRef, paid_at AS paidAt,
  initial_ready_at AS initialReadyAt, latest_revision_id AS latestRevisionId, active_revision_id AS activeRevisionId,
  corrections_used AS correctionsUsed, credited_minor AS creditedMinor, stop_billable_at AS stopBillableAt,
  CASE WHEN credited_minor=amount_minor THEN 'full' WHEN credited_minor>0 THEN 'partial' ELSE 'none' END AS creditState,
  financial_review_required AS financialReviewRequiredNumber,
  deletion_generation AS deletionGeneration, content_state AS contentState, created_at AS createdAt`;
const REVISION_COLUMNS = `id, order_id AS orderId, sequence, submission_key AS submissionKey, purpose,
  source_draft_version AS sourceDraftVersion, source_revision_id AS sourceRevisionId,repair_evidence_ref AS repairEvidenceRef,payload_json AS payloadJson, payload_hash AS payloadHash,
  child_count AS childCount, authority_ref AS authorityRef, recipe_version AS recipeVersion, workflow_id AS workflowId,
  submitted_at AS submittedAt, deadline_at AS deadlineAt, ready_at AS readyAt, status, deletion_generation AS deletionGeneration, terminal_at AS terminalAt`;
const ACTION_COLUMNS = `action_key AS actionKey, order_id AS orderId, revision_id AS revisionId, kind, state, attempts,
  available_at AS availableAt, lease_token AS leaseToken, lease_until AS leaseUntil`;
const ATTEMPT_COLUMNS = `id, action_key AS actionKey, order_id AS orderId, revision_id AS revisionId,
  attempt_number AS attemptNumber, provider, provider_ref AS providerRef, output_ref AS outputRef, status, lease_token AS leaseToken,
  lease_until AS leaseUntil, estimated_cost_micros AS estimatedCostMicros, actual_cost_micros AS actualCostMicros,
  deletion_generation AS deletionGeneration`;
const ARTIFACT_COLUMNS = `revision_id AS revisionId, child_slot AS childSlot, kind, object_key AS objectKey,
  sha256, byte_length AS byteLength, mime_type AS mimeType, verified_at AS verifiedAt, deletion_generation AS deletionGeneration`;
const REFUND_COLUMNS = `order_id AS orderId, reason, evidence_ref AS evidenceRef, amount_minor AS amountMinor,
  currency, payment_ref AS paymentRef, idempotency_key AS idempotencyKey, provider_ref AS providerRef, state,
  outcome_unknown AS outcomeUnknownNumber, lease_token AS leaseToken, lease_until AS leaseUntil, attempts,
  created_at AS createdAt, succeeded_at AS succeededAt`;
const CHECKOUT_COLUMNS = `attempt_key AS attemptKey, order_id AS orderId, session_ref AS sessionRef,
  return_nonce_hash AS returnNonceHash, return_claim_token AS returnClaimToken, return_claimed_at AS returnClaimedAt,
  reserved_cost_micros AS reservedCostMicros, status, capacity_released_at AS capacityReleasedAt, created_at AS createdAt, updated_at AS updatedAt`;
const DELETION_COLUMNS = `id, order_id AS orderId, scope, draft_version AS draftVersion, external_manifest_ref AS externalManifestRef,
  generation, state, created_at AS createdAt, completed_at AS completedAt`;

function reject<T>(reason: string): MutationResult<T> { return { status: "rejected", reason }; }
function result<T>(value: T, applied: boolean): MutationResult<T> { return { status: applied ? "applied" : "duplicate", value }; }
function checkedTime(now: number): void { requireSafeInteger(now, "server timestamp"); }
function leaseEnd(now: number, duration: number): number {
  checkedTime(now); requireSafeInteger(duration, "lease duration", 1);
  const end = now + duration; requireSafeInteger(end, "lease expiry"); return end;
}

/**
 * Server-only ledger. Callers establish identity and verify provider signatures.
 * Every multi-record transition is a D1 batch; every dependent insert is guarded.
 * External calls never run inside these transactions. No customer payloads are logged.
 */
export class OrderLedger {
  constructor(private readonly db: D1Database, private readonly options: LedgerOptions = {}) {}

  private statement(sql: string, ...values: (string | number | null)[]): D1PreparedStatement {
    return this.db.prepare(sql).bind(...values);
  }
  private async observe<T>(operation: LedgerObservation["operation"], work: () => Promise<MutationResult<T>>): Promise<MutationResult<T>> {
    try {
      const outcome = await work();
      try { this.options.observe?.({ operation, outcome: outcome.status }); } catch { /* A sink cannot repeat a mutation. */ }
      return outcome;
    } catch (error) {
      try { this.options.observe?.({ operation, outcome: "error" }); } catch { /* Preserve the original result. */ }
      throw error;
    }
  }

  async getOrder(orderId: string): Promise<OrderRecord | null> {
    const row = await this.statement(`SELECT ${ORDER_COLUMNS} FROM orders WHERE id = ?`, orderId)
      .first<Omit<OrderRecord, "policy" | "financialReviewRequired"> & { policyJson: string; financialReviewRequiredNumber: number }>();
    if (!row) return null;
    const { policyJson, financialReviewRequiredNumber, ...order } = row;
    return { ...order, financialReviewRequired: financialReviewRequiredNumber === 1, policy: JSON.parse(policyJson) as OrderPolicy };
  }
  async getDraft(orderId: string): Promise<DraftRecord | null> {
    const row = await this.statement(`SELECT order_id AS orderId, version, payload_json AS payloadJson,
      payload_hash AS payloadHash, authority_ref AS authorityRef, child_count AS childCount,
      deletion_generation AS deletionGeneration, saved_at AS savedAt FROM drafts WHERE order_id = ?`, orderId)
      .first<Omit<DraftRecord, "payload"> & { payloadJson: string | null }>();
    if (!row) return null;
    const { payloadJson, ...draft } = row;
    return { ...draft, payload: payloadJson === null ? null : JSON.parse(payloadJson) as FamilyChecklist };
  }
  async getRevision(revisionId: string): Promise<RevisionRecord | null> {
    const row = await this.statement(`SELECT ${REVISION_COLUMNS} FROM revisions WHERE id = ?`, revisionId)
      .first<Omit<RevisionRecord, "payload"> & { payloadJson: string | null }>();
    if (!row) return null;
    const { payloadJson, ...revision } = row;
    return { ...revision, payload: payloadJson === null ? null : JSON.parse(payloadJson) as FamilyChecklist };
  }
  async getAction(actionKey: string): Promise<ActionRecord | null> {
    return this.statement(`SELECT ${ACTION_COLUMNS} FROM outbox_actions WHERE action_key = ?`, actionKey).first<ActionRecord>();
  }
  async getRefund(orderId: string): Promise<RefundRecord | null> {
    const row = await this.statement(`SELECT ${REFUND_COLUMNS} FROM refund_obligations WHERE order_id = ?`, orderId)
      .first<Omit<RefundRecord, "outcomeUnknown"> & { outcomeUnknownNumber: number }>();
    if (!row) return null;
    const { outcomeUnknownNumber, ...refund } = row;
    return { ...refund, outcomeUnknown: outcomeUnknownNumber === 1 };
  }
  async getProviderAttempt(id: string): Promise<ProviderAttemptRecord | null> {
    return this.statement(`SELECT ${ATTEMPT_COLUMNS} FROM provider_attempts WHERE id = ?`, id).first<ProviderAttemptRecord>();
  }
  async getCheckoutByAttempt(attemptKey: string): Promise<CheckoutRecord | null> {
    return this.statement(`SELECT ${CHECKOUT_COLUMNS} FROM checkout_reservations WHERE attempt_key = ?`, attemptKey).first<CheckoutRecord>();
  }
  async getCheckoutBySession(sessionRef: string): Promise<CheckoutRecord | null> {
    return this.statement(`SELECT ${CHECKOUT_COLUMNS} FROM checkout_reservations WHERE session_ref = ?`, sessionRef).first<CheckoutRecord>();
  }
  async getCheckoutByOrder(orderId: string): Promise<CheckoutRecord | null> {
    return this.statement(`SELECT ${CHECKOUT_COLUMNS} FROM checkout_reservations WHERE order_id = ?`, orderId).first<CheckoutRecord>();
  }
  async listOpenCheckouts(limit = 50): Promise<readonly Pick<CheckoutRecord, "attemptKey" | "orderId" | "sessionRef" | "status" | "updatedAt">[]> {
    requireSafeInteger(limit, "page size", 1); if (limit > 100) throw new Error("Page too large");
    return (await this.statement(`SELECT attempt_key AS attemptKey, order_id AS orderId, session_ref AS sessionRef, status, updated_at AS updatedAt
      FROM checkout_reservations WHERE status IN ('reserved', 'payable') ORDER BY updated_at, attempt_key LIMIT ?`, limit)
      .all<Pick<CheckoutRecord, "attemptKey" | "orderId" | "sessionRef" | "status" | "updatedAt">>()).results;
  }
  async listOrdersForBuyer(buyerRef: string, limit = 20, afterId = ""): Promise<readonly OrderRecord[]> {
    requireSafeInteger(limit, "page size", 1); if (limit > 100) throw new Error("Page too large");
    const rows = await this.statement(`SELECT id FROM orders WHERE buyer_ref = ? AND payment_ref IS NOT NULL AND id > ? ORDER BY id LIMIT ?`, buyerRef, afterId, limit).all<{id: string}>();
    const orders = await Promise.all(rows.results.map((row) => this.getOrder(row.id)));
    return orders.filter((order): order is OrderRecord => order !== null);
  }
  async listPaidBuyerRefs(limit = 50, afterBuyerRef = ""): Promise<readonly string[]> {
    requireSafeInteger(limit, "page size", 1); if (limit > 100) throw new Error("Page too large");
    return (await this.statement(`SELECT DISTINCT buyer_ref AS buyerRef FROM orders WHERE payment_ref IS NOT NULL AND buyer_ref > ? ORDER BY buyer_ref LIMIT ?`, afterBuyerRef, limit)
      .all<{buyerRef: string}>()).results.map((row) => row.buyerRef);
  }
  async getDeletion(deletionId: string): Promise<DeletionRecord | null> {
    return this.statement(`SELECT ${DELETION_COLUMNS} FROM deletion_intents WHERE id = ?`, deletionId).first<DeletionRecord>();
  }
  async listPendingDeletions(limit = 50): Promise<readonly DeletionRecord[]> {
    requireSafeInteger(limit, "page size", 1); if (limit > 100) throw new Error("Page too large");
    return (await this.statement(`SELECT ${DELETION_COLUMNS} FROM deletion_intents WHERE state = 'pending' ORDER BY created_at, id LIMIT ?`, limit).all<DeletionRecord>()).results;
  }

  async listOverdueOrders(now: number, limit = 50): Promise<readonly string[]> {
    checkedTime(now); requireSafeInteger(limit, "page size", 1); if (limit > 100) throw new Error("Page too large");
    const rows = await this.statement(`SELECT DISTINCT o.id FROM revisions r JOIN orders o ON o.id = r.order_id
      WHERE r.deadline_at < ? AND (r.ready_at IS NULL OR r.ready_at > r.deadline_at) AND o.payment_ref IS NOT NULL
      AND o.financial_review_required=0
      AND (r.status <> 'cancelled' OR r.terminal_at >= r.deadline_at)
      AND o.credited_minor < o.amount_minor AND NOT EXISTS (SELECT 1 FROM refund_obligations WHERE order_id = o.id)
      ORDER BY r.deadline_at, o.id LIMIT ?`, now, limit).all<{id: string}>();
    return rows.results.map((row) => row.id);
  }
  async listUncertainProviderAttempts(limit = 50): Promise<readonly ProviderAttemptRecord[]> {
    requireSafeInteger(limit, "page size", 1); if (limit > 100) throw new Error("Page too large");
    return (await this.statement(`SELECT ${ATTEMPT_COLUMNS} FROM provider_attempts WHERE status = 'unknown' ORDER BY lease_until, id LIMIT ?`, limit).all<ProviderAttemptRecord>()).results;
  }
  async listRefundOrders(limit = 50): Promise<readonly string[]> {
    requireSafeInteger(limit, "page size", 1); if (limit > 100) throw new Error("Page too large");
    return (await this.statement(`SELECT order_id AS orderId FROM refund_obligations WHERE state <> 'succeeded' ORDER BY updated_at, order_id LIMIT ?`, limit)
      .all<{orderId: string}>()).results.map((row) => row.orderId);
  }
  async listPendingRevisions(limit = 50): Promise<readonly Pick<RevisionRecord, "id" | "orderId" | "workflowId" | "status" | "deadlineAt">[]> {
    requireSafeInteger(limit, "page size", 1); if (limit > 100) throw new Error("Page too large");
    return (await this.statement(`SELECT id, order_id AS orderId, workflow_id AS workflowId, status, deadline_at AS deadlineAt
      FROM revisions WHERE status IN ('queued', 'running') ORDER BY deadline_at, id LIMIT ?`, limit)
      .all<Pick<RevisionRecord, "id" | "orderId" | "workflowId" | "status" | "deadlineAt">>()).results;
  }

  async failRevision(input: { revisionId: string; reason: "provider_failure" | "invalid_output" | "missing_asset"; evidenceRef: string; now: number }): Promise<MutationResult<RevisionRecord>> {
    return this.observe("publication", async () => {
      checkedTime(input.now); requireReference(input.evidenceRef, "failure evidence");
      const writes = await this.db.batch([
        this.statement(`UPDATE revisions SET status = 'failed', terminal_reason = ?, terminal_at = ? WHERE id = ? AND status IN ('queued', 'running') AND submitted_at <= ?`, input.reason, input.now, input.revisionId, input.now),
        this.statement(`UPDATE orders SET fulfillment_state = 'failed', updated_at = ? WHERE latest_revision_id = ?
          AND EXISTS (SELECT 1 FROM revisions WHERE id = ? AND status = 'failed' AND terminal_reason = ?)`, input.now, input.revisionId, input.revisionId, input.reason),
      ]);
      const revision = await this.getRevision(input.revisionId);
      if (!revision || revision.status !== "failed") return reject("revision_not_active");
      // Failure remains durable if the process stops before creating the obligation.
      // The independent deadline scan still catches the accepted, never-ready revision.
      await this.createVerifiedRefund({orderId: revision.orderId, reason: "terminal_failure", evidenceRef: input.evidenceRef, now: input.now});
      return result(revision, (writes[0]?.meta.changes ?? 0) > 0);
    });
  }

  async configureAdmission(input: { maxOpenOrders: number; maxReservedCostMicros: number; salesPaused: boolean }, now: number): Promise<void> {
    checkedTime(now); requireSafeInteger(input.maxOpenOrders, "admission capacity"); requireSafeInteger(input.maxReservedCostMicros, "reserved cost");
    await this.statement(`INSERT INTO admission_control(id,max_open_orders,max_reserved_cost_micros,sales_paused,updated_at) VALUES (1, ?, ?, ?, ?)
      ON CONFLICT(id) DO UPDATE SET max_open_orders = excluded.max_open_orders,
      max_reserved_cost_micros = excluded.max_reserved_cost_micros, sales_paused = excluded.sales_paused, updated_at = excluded.updated_at`,
    input.maxOpenOrders, input.maxReservedCostMicros, Number(input.salesPaused), now).run();
  }

  async reserveCheckout(input: { orderId: string; buyerRef: string; attemptKey: string; returnNonceHash: string; policy: OrderPolicy; now: number }): Promise<MutationResult<OrderRecord>> {
    return this.observe("checkout", async () => {
      const { orderId, buyerRef, attemptKey, returnNonceHash, now } = input;
      for (const ref of [orderId, buyerRef, attemptKey]) requireReference(ref, "checkout reference");
      requireDigest(returnNonceHash); checkedTime(now);
      const policy = validatePolicy(input.policy); const policyJson = canonicalJson(policy);
      const writes = await this.db.batch([
        this.statement(`INSERT OR IGNORE INTO orders (id, buyer_ref, amount_minor, currency, policy_json, created_at, updated_at)
          SELECT ?, ?, ?, ?, ?, ?, ? FROM admission_control a WHERE a.id = 1 AND a.sales_paused = 0
          AND (SELECT COUNT(*) FROM checkout_reservations WHERE capacity_released_at IS NULL) < a.max_open_orders
          AND COALESCE((SELECT SUM(reserved_cost_micros) FROM checkout_reservations WHERE capacity_released_at IS NULL), 0) + ? <= a.max_reserved_cost_micros
          AND NOT EXISTS (SELECT 1 FROM checkout_reservations WHERE attempt_key = ?)`,
        orderId, buyerRef, policy.amountMinor, policy.currency, policyJson, now, now, policy.maxProductionCostMicros, attemptKey),
        this.statement(`INSERT OR IGNORE INTO checkout_reservations
          (attempt_key, order_id, return_nonce_hash, reserved_cost_micros, created_at, updated_at)
          SELECT ?, id, ?, ?, ?, ? FROM orders WHERE id = ? AND buyer_ref = ? AND policy_json = ?
          AND NOT EXISTS (SELECT 1 FROM checkout_reservations WHERE order_id = ?)`,
        attemptKey, returnNonceHash, policy.maxProductionCostMicros, now, now, orderId, buyerRef, policyJson, orderId),
      ]);
      const checkout = await this.statement(`SELECT order_id AS orderId, return_nonce_hash AS nonceHash FROM checkout_reservations WHERE attempt_key = ?`, attemptKey)
        .first<{ orderId: string; nonceHash: string }>();
      const order = checkout ? await this.getOrder(checkout.orderId) : null;
      if (!order || checkout?.orderId !== orderId || checkout.nonceHash !== returnNonceHash || order.buyerRef !== buyerRef || canonicalJson(order.policy) !== policyJson) return reject("admission_or_idempotency_conflict");
      return result(order, (writes[1]?.meta.changes ?? 0) > 0);
    });
  }

  async attachCheckoutSession(input: { attemptKey: string; sessionRef: string; now: number }): Promise<MutationResult<string>> {
    return this.observe("checkout", async () => {
      const { attemptKey, sessionRef, now } = input; requireReference(sessionRef, "checkout session"); checkedTime(now);
      const write = await this.statement(`UPDATE checkout_reservations SET session_ref = ?, status = 'payable', updated_at = ?
        WHERE attempt_key = ? AND session_ref IS NULL AND status = 'reserved'`, sessionRef, now, attemptKey).run();
      const row = await this.statement(`SELECT session_ref AS sessionRef FROM checkout_reservations WHERE attempt_key = ?`, attemptKey).first<{sessionRef: string | null}>();
      return row?.sessionRef === sessionRef ? result(sessionRef, write.meta.changes > 0) : reject("checkout_conflict");
    });
  }

  async recordVerifiedPayment(input: { provider: string; eventId: string; eventHash: string; attemptKey: string; sessionRef: string; paymentRef: string; amountMinor: number; currency: string; paidAt: number; observedAt: number }): Promise<MutationResult<OrderRecord>> {
    return this.observe("payment", async () => {
      const { provider, eventId, eventHash, attemptKey, sessionRef, paymentRef, amountMinor, currency, paidAt, observedAt: now } = input;
      for (const ref of [provider, eventId, sessionRef, paymentRef]) requireReference(ref, "payment reference");
      requireDigest(eventHash); checkedTime(now); checkedTime(paidAt); requireSafeInteger(amountMinor, "amount", 1);
      if (paidAt > now) return reject("future_payment");
      const writes = await this.db.batch([
        this.statement(`INSERT OR IGNORE INTO event_inbox (provider, event_id, event_hash, order_id, kind, outcome, received_at)
          VALUES (?, ?, ?, (SELECT order_id FROM checkout_reservations WHERE attempt_key = ?), 'payment', 'received', ?)`, provider, eventId, eventHash, attemptKey, now),
        this.statement(`UPDATE checkout_reservations SET session_ref = COALESCE(session_ref, ?), updated_at = ?
          WHERE attempt_key = ? AND (session_ref IS NULL OR session_ref = ?)
          AND EXISTS (SELECT 1 FROM event_inbox e WHERE e.provider = ? AND e.event_id = ? AND e.event_hash = ? AND e.order_id = checkout_reservations.order_id)`,
        sessionRef, now, attemptKey, sessionRef, provider, eventId, eventHash),
        this.statement(`UPDATE orders SET payment_state = 'paid', payment_ref = ?, paid_at = ?, updated_at = ?
          WHERE payment_ref IS NULL AND payment_state IN ('pending', 'failed') AND amount_minor = ? AND currency = ? AND created_at <= ?
          AND id IN (SELECT c.order_id FROM checkout_reservations c JOIN event_inbox e ON e.order_id = c.order_id
            WHERE c.attempt_key = ? AND c.session_ref = ? AND e.provider = ? AND e.event_id = ? AND e.event_hash = ?)`,
        paymentRef, paidAt, now, amountMinor, currency, paidAt, attemptKey, sessionRef, provider, eventId, eventHash),
        this.statement(`UPDATE checkout_reservations SET status = 'paid', capacity_released_at = NULL, updated_at = ?
          WHERE attempt_key = ? AND EXISTS (SELECT 1 FROM orders o JOIN event_inbox e ON e.order_id = o.id
            WHERE o.id = checkout_reservations.order_id AND o.payment_ref = ? AND o.amount_minor = ? AND o.currency = ?
            AND e.provider = ? AND e.event_id = ? AND e.event_hash = ?)`, now, attemptKey, paymentRef, amountMinor, currency, provider, eventId, eventHash),
        this.statement(`UPDATE event_inbox SET outcome = CASE WHEN EXISTS
          (SELECT 1 FROM orders WHERE id = event_inbox.order_id AND payment_ref = ? AND amount_minor = ? AND currency = ?) THEN 'applied' ELSE 'rejected' END,
          processed_at = ? WHERE provider = ? AND event_id = ? AND event_hash = ?`, paymentRef, amountMinor, currency, now, provider, eventId, eventHash),
        this.statement(`INSERT OR IGNORE INTO outbox_actions (action_key, order_id, kind, available_at, created_at, updated_at)
          SELECT 'access:' || o.id, o.id, 'notify_access', ?, ?, ? FROM orders o JOIN event_inbox e ON e.order_id = o.id
          WHERE e.provider = ? AND e.event_id = ? AND e.event_hash = ? AND e.outcome = 'applied'`, now, now, now, provider, eventId, eventHash),
        this.statement(`INSERT OR IGNORE INTO ledger_events SELECT 'paid:' || o.id, o.id, NULL, 'payment_confirmed', ?
          FROM orders o JOIN event_inbox e ON e.order_id = o.id WHERE e.provider = ? AND e.event_id = ? AND e.event_hash = ? AND e.outcome = 'applied'`, now, provider, eventId, eventHash),
        this.statement(`UPDATE admission_control SET sales_paused = 1, updated_at = ? WHERE id = 1 AND
          ((SELECT COUNT(*) FROM checkout_reservations WHERE capacity_released_at IS NULL) > max_open_orders OR
          COALESCE((SELECT SUM(reserved_cost_micros) FROM checkout_reservations WHERE capacity_released_at IS NULL), 0) > max_reserved_cost_micros)`, now),
      ]);
      const event = await this.statement(`SELECT order_id AS orderId, outcome FROM event_inbox WHERE provider = ? AND event_id = ? AND event_hash = ?`, provider, eventId, eventHash)
        .first<{ orderId: string | null; outcome: string }>();
      const order = event?.orderId ? await this.getOrder(event.orderId) : null;
      if (!order || event?.outcome !== "applied" || order.paymentRef !== paymentRef) return reject("payment_mismatch");
      return result(order, (writes[2]?.meta.changes ?? 0) > 0);
    });
  }

  async recordVerifiedCheckoutClosure(input: { attemptKey: string; sessionRef: string; status: "expired" | "failed"; now: number }): Promise<MutationResult<string>> {
    return this.observe("checkout", async () => {
      checkedTime(input.now);
      const write = await this.statement(`UPDATE checkout_reservations SET status = ?, capacity_released_at = ?, updated_at = ?
        WHERE attempt_key = ? AND session_ref = ? AND status IN ('reserved', 'payable')
        AND EXISTS (SELECT 1 FROM orders WHERE id = checkout_reservations.order_id AND payment_ref IS NULL)`,
      input.status, input.now, input.now, input.attemptKey, input.sessionRef).run();
      const row = await this.statement(`SELECT status, session_ref AS sessionRef FROM checkout_reservations WHERE attempt_key = ?`, input.attemptKey).first<{status: string; sessionRef: string | null}>();
      return row?.status === input.status && row.sessionRef === input.sessionRef ? result(input.status, write.meta.changes > 0) : reject("payable_or_paid_obligation");
    });
  }

  async claimCheckoutReturn(input: { orderId: string; nonceHash: string; claimToken: string; now: number }): Promise<MutationResult<string>> {
    return this.observe("checkout", async () => {
      requireDigest(input.nonceHash); requireReference(input.claimToken, "return claim"); checkedTime(input.now);
      const write = await this.statement(`UPDATE checkout_reservations SET return_claim_token = ?, return_claimed_at = ?
        WHERE order_id = ? AND return_nonce_hash = ? AND return_claim_token IS NULL AND status = 'paid'
        AND EXISTS (SELECT 1 FROM orders WHERE id = ? AND payment_ref IS NOT NULL)`, input.claimToken, input.now, input.orderId, input.nonceHash, input.orderId).run();
      const row = await this.statement(`SELECT return_claim_token AS claimToken FROM checkout_reservations WHERE order_id = ? AND return_nonce_hash = ? AND status = 'paid'`, input.orderId, input.nonceHash).first<{claimToken: string | null}>();
      return row?.claimToken === input.claimToken ? result(input.orderId, write.meta.changes > 0) : reject("invalid_return_claim");
    });
  }

  async saveDraft(input: { orderId: string; expectedVersion: number; payload: FamilyChecklist; authorityRef: string; now: number }): Promise<MutationResult<DraftRecord>> {
    return this.observe("draft", async () => {
      requireSafeInteger(input.expectedVersion, "draft version"); requireReference(input.authorityRef, "authority evidence"); checkedTime(input.now);
      const payload = validateChecklist(input.payload); const json = canonicalJson(payload); const hash = await digest(json);
      const writes = await this.db.batch([
        this.statement(`INSERT INTO drafts (order_id, version, payload_json, payload_hash, child_count, authority_ref, deletion_generation, saved_at)
          SELECT id, 1, ?, ?, ?, ?, deletion_generation, ? FROM orders WHERE id = ? AND payment_state = 'paid'
          AND refund_state = 'none' AND stop_billable_at IS NULL AND content_state = 'active'
          AND ? <= json_extract(policy_json, '$.maxChildren') AND (? = 0 OR EXISTS (SELECT 1 FROM drafts WHERE order_id = ? AND version = ?))
          ON CONFLICT(order_id) DO UPDATE SET version = drafts.version + 1, payload_json = excluded.payload_json,
          payload_hash = excluded.payload_hash, child_count = excluded.child_count, authority_ref = excluded.authority_ref,
          deletion_generation = excluded.deletion_generation, saved_at = excluded.saved_at WHERE drafts.version = ?`,
        json, hash, payload.children.length, input.authorityRef, input.now, input.orderId, payload.children.length, input.expectedVersion, input.orderId, input.expectedVersion, input.expectedVersion),
        this.statement(`UPDATE orders SET personalization_state = CASE WHEN latest_revision_id IS NULL THEN 'draft' ELSE personalization_state END, updated_at = ?
          WHERE id = ? AND EXISTS (SELECT 1 FROM drafts WHERE order_id = ? AND version = ? AND payload_hash = ? AND authority_ref = ?)`,
        input.now, input.orderId, input.orderId, input.expectedVersion + 1, hash, input.authorityRef),
      ]);
      const draft = await this.getDraft(input.orderId);
      if (!draft || draft.version !== input.expectedVersion + 1 || draft.payloadHash !== hash || draft.authorityRef !== input.authorityRef) return reject("draft_version_or_entitlement_conflict");
      return result(draft, (writes[0]?.meta.changes ?? 0) > 0);
    });
  }

  async submitRevision(input: { orderId: string; revisionId: string; submissionKey: string; expectedDraftVersion: number; purpose: RevisionPurpose; recipeVersion: string; repairEvidenceRef?: string; now: number }): Promise<MutationResult<RevisionRecord>> {
    return this.observe("submission", async () => {
      if (input.purpose==='repair') return reject('verified_repair_command_required');
      for (const ref of [input.revisionId, input.submissionKey, input.recipeVersion]) requireReference(ref, "revision reference");
      if (input.revisionId.length > 80) throw new Error("Revision reference too long");
      if (input.repairEvidenceRef) requireReference(input.repairEvidenceRef, "repair evidence");
      requireSafeInteger(input.expectedDraftVersion, "draft version", 1); checkedTime(input.now);
      const { orderId, revisionId, submissionKey, expectedDraftVersion, purpose, recipeVersion, now } = input;
      const workflowId = `fulfill-${revisionId}`;
      const writes = await this.db.batch([
        this.statement(`INSERT OR IGNORE INTO revisions (id, order_id, sequence, submission_key, purpose, source_draft_version,
          payload_json, payload_hash, child_count, authority_ref, repair_evidence_ref, recipe_version, workflow_id,
          submitted_at, deadline_at, status, deletion_generation)
          SELECT ?, o.id, COALESCE((SELECT MAX(sequence) FROM revisions WHERE order_id = o.id), 0) + 1, ?, ?, d.version,
          d.payload_json, d.payload_hash, d.child_count, d.authority_ref, ?, ?, ?, ?, ? + json_extract(o.policy_json, '$.productionWindowMs'), 'queued', o.deletion_generation
          FROM orders o JOIN drafts d ON d.order_id = o.id WHERE o.id = ? AND d.version = ? AND d.payload_json IS NOT NULL
          AND o.payment_state = 'paid' AND o.refund_state = 'none' AND o.stop_billable_at IS NULL AND o.content_state = 'active'
          AND d.deletion_generation = o.deletion_generation AND d.child_count <= json_extract(o.policy_json, '$.maxChildren')
          AND EXISTS (SELECT 1 FROM checkout_reservations WHERE order_id = o.id AND capacity_released_at IS NULL)
          AND ? >= d.saved_at AND ? >= o.paid_at AND ? <= 9007199254740991 - json_extract(o.policy_json, '$.productionWindowMs')
          AND NOT EXISTS (SELECT 1 FROM revisions WHERE order_id = o.id AND status IN ('queued', 'running'))
          AND ((? = 'initial' AND NOT EXISTS (SELECT 1 FROM revisions WHERE order_id = o.id AND purpose = 'initial'))
            OR (? = 'correction' AND o.initial_ready_at IS NOT NULL AND ? >= o.initial_ready_at AND ? <= o.initial_ready_at + json_extract(o.policy_json, '$.correctionWindowMs')
              AND o.corrections_used < json_extract(o.policy_json, '$.maxCorrections'))
            OR (? = 'repair' AND o.initial_ready_at IS NOT NULL AND ? IS NOT NULL))`,
        revisionId, submissionKey, purpose, input.repairEvidenceRef ?? null, recipeVersion, workflowId, now, now, orderId, expectedDraftVersion,
        now, now, now, purpose, purpose, now, now, purpose, input.repairEvidenceRef ?? null),
        this.statement(`UPDATE orders SET latest_revision_id = ?, personalization_state = 'submitted', fulfillment_state = 'queued',
          corrections_used = (SELECT COUNT(*) FROM revisions WHERE order_id = ? AND purpose = 'correction'), updated_at = ?
          WHERE id = ? AND EXISTS (SELECT 1 FROM revisions r WHERE r.id = ? AND r.order_id = orders.id AND r.submission_key = ?
            AND r.source_draft_version = ? AND r.purpose = ? AND r.recipe_version = ?
            AND (orders.latest_revision_id IS NULL OR r.sequence > (SELECT sequence FROM revisions WHERE id = orders.latest_revision_id)))`,
        revisionId, orderId, now, orderId, revisionId, submissionKey, expectedDraftVersion, purpose, recipeVersion),
        this.statement(`INSERT OR IGNORE INTO outbox_actions (action_key, order_id, revision_id, kind, available_at, created_at, updated_at)
          SELECT 'fulfill:' || r.id, r.order_id, r.id, 'fulfill', ?, ?, ? FROM revisions r JOIN orders o ON o.id = r.order_id
          WHERE r.id = ? AND r.order_id = ? AND r.submission_key = ? AND r.source_draft_version = ? AND r.purpose = ? AND r.recipe_version = ?
          AND r.status IN ('queued', 'running') AND o.refund_state = 'none' AND o.content_state = 'active' AND r.deletion_generation = o.deletion_generation`,
        now, now, now, revisionId, orderId, submissionKey, expectedDraftVersion, purpose, recipeVersion),
        this.statement(`INSERT OR IGNORE INTO ledger_events SELECT 'submitted:' || id, order_id, id, 'revision_submitted', submitted_at
          FROM revisions WHERE id = ? AND order_id = ? AND submission_key = ? AND source_draft_version = ? AND purpose = ? AND recipe_version = ?`,
        revisionId, orderId, submissionKey, expectedDraftVersion, purpose, recipeVersion),
      ]);
      const revision = await this.getRevision(revisionId);
      if (!revision || revision.orderId !== orderId || revision.submissionKey !== submissionKey || revision.sourceDraftVersion !== expectedDraftVersion
        || revision.purpose !== purpose || revision.recipeVersion !== recipeVersion) return reject("submission_conflict");
      return result(revision, (writes[0]?.meta.changes ?? 0) > 0);
    });
  }

  /** Caller supplies objective asset/access evidence and a configured upper bound; customer drafts are never changed. */
  async requestVerifiedRepair(input: {orderId:string;expectedActiveRevisionId:string;revisionId:string;submissionKey:string;evidenceRef:string;
    recipeVersion:string;estimatedRepairCostMicros:number;now:number}): Promise<MutationResult<RevisionRecord>> {
    return this.observe('submission',async()=>{
      for (const ref of [input.orderId,input.expectedActiveRevisionId,input.revisionId,input.submissionKey,input.evidenceRef,input.recipeVersion]) requireReference(ref,'repair reference');
      if (input.revisionId.length>80) throw new Error('Revision reference too long');
      requireSafeInteger(input.estimatedRepairCostMicros,'repair cost reservation'); checkedTime(input.now);
      const deadline=await this.ensureDeadlineRefund({orderId:input.orderId,now:input.now});
      if (deadline.status!=='rejected') return reject('refund_obligation_exists');
      const writes=await this.db.batch([
        this.statement(`INSERT OR IGNORE INTO revisions(id,order_id,sequence,submission_key,purpose,source_draft_version,source_revision_id,
          payload_json,payload_hash,child_count,authority_ref,repair_evidence_ref,recipe_version,workflow_id,submitted_at,deadline_at,status,deletion_generation)
          SELECT ?,o.id,COALESCE((SELECT MAX(sequence) FROM revisions WHERE order_id=o.id),0)+1,?,'repair',source.source_draft_version,source.id,
            source.payload_json,source.payload_hash,source.child_count,source.authority_ref,?,?,?, ?,?+json_extract(o.policy_json,'$.productionWindowMs'),'queued',o.deletion_generation
          FROM orders o JOIN revisions source ON source.id=o.active_revision_id WHERE o.id=? AND source.id=? AND source.status='ready'
          AND source.payload_json IS NOT NULL AND source.deletion_generation=o.deletion_generation AND o.content_state='active'
          AND o.payment_state='paid' AND o.refund_state='none' AND o.financial_review_required=0 AND o.stop_billable_at IS NULL
          AND o.initial_ready_at IS NOT NULL AND ?>=source.ready_at AND ?<=9007199254740991-json_extract(o.policy_json,'$.productionWindowMs')
          AND ?+json_extract(o.policy_json,'$.productionWindowMs')<=o.initial_ready_at+json_extract(o.policy_json,'$.accessWindowMs')
          AND EXISTS (SELECT 1 FROM checkout_reservations WHERE order_id=o.id AND capacity_released_at IS NULL)
          AND NOT EXISTS (SELECT 1 FROM revisions WHERE order_id=o.id AND status IN ('queued','running'))
          AND NOT EXISTS (SELECT 1 FROM provider_attempts WHERE order_id=o.id AND status IN ('in_flight','unknown'))
          AND COALESCE((SELECT SUM(COALESCE(actual_cost_micros,estimated_cost_micros)) FROM provider_attempts WHERE order_id=o.id),0)+?<=json_extract(o.policy_json,'$.maxProductionCostMicros')`,
          input.revisionId,input.submissionKey,input.evidenceRef,input.recipeVersion,`fulfill-${input.revisionId}`,input.now,input.now,input.orderId,input.expectedActiveRevisionId,
          input.now,input.now,input.now,input.estimatedRepairCostMicros),
        this.statement(`UPDATE orders SET latest_revision_id=?,fulfillment_state='queued',updated_at=? WHERE id=? AND active_revision_id=?
          AND EXISTS (SELECT 1 FROM revisions r WHERE r.id=? AND r.order_id=orders.id AND r.purpose='repair' AND r.source_revision_id=?
            AND r.submission_key=? AND r.repair_evidence_ref=? AND r.recipe_version=? AND r.status='queued')`,
          input.revisionId,input.now,input.orderId,input.expectedActiveRevisionId,input.revisionId,input.expectedActiveRevisionId,input.submissionKey,input.evidenceRef,input.recipeVersion),
        this.statement(`INSERT OR IGNORE INTO outbox_actions(action_key,order_id,revision_id,kind,available_at,created_at,updated_at)
          SELECT 'fulfill:'||r.id,r.order_id,r.id,'fulfill',?,?,? FROM revisions r JOIN orders o ON o.id=r.order_id WHERE r.id=? AND r.order_id=?
          AND r.purpose='repair' AND r.source_revision_id=? AND r.submission_key=? AND r.repair_evidence_ref=? AND r.recipe_version=?
          AND r.status IN ('queued','running') AND o.refund_state='none' AND o.stop_billable_at IS NULL AND o.content_state='active'
          AND r.deletion_generation=o.deletion_generation`,input.now,input.now,input.now,input.revisionId,input.orderId,input.expectedActiveRevisionId,
          input.submissionKey,input.evidenceRef,input.recipeVersion),
        this.statement(`INSERT OR IGNORE INTO ledger_events SELECT 'submitted:'||id,order_id,id,'revision_submitted',submitted_at FROM revisions
          WHERE id=? AND order_id=? AND purpose='repair' AND source_revision_id=? AND submission_key=? AND repair_evidence_ref=? AND recipe_version=?`,
          input.revisionId,input.orderId,input.expectedActiveRevisionId,input.submissionKey,input.evidenceRef,input.recipeVersion),
      ]);
      const revision=await this.getRevision(input.revisionId);
      if (!revision || revision.orderId!==input.orderId || revision.purpose!=='repair' || revision.sourceRevisionId!==input.expectedActiveRevisionId
        || revision.submissionKey!==input.submissionKey || revision.repairEvidenceRef!==input.evidenceRef || revision.recipeVersion!==input.recipeVersion) return reject('repair_conflict_or_unavailable');
      return result(revision,(writes[0]?.meta.changes ?? 0)>0);
    });
  }

  async listDueActions(now: number, limit = 50): Promise<readonly ActionRecord[]> {
    checkedTime(now); requireSafeInteger(limit, "page size", 1); if (limit > 100) throw new Error("Page too large");
    return (await this.statement(`SELECT ${ACTION_COLUMNS} FROM outbox_actions WHERE state IN ('pending', 'failed', 'unknown')
      AND available_at <= ? ORDER BY available_at, action_key LIMIT ?`, now, limit).all<ActionRecord>()).results;
  }
  async claimAction(input: { actionKey: string; leaseToken: string; now: number; leaseMs: number }): Promise<MutationResult<ActionRecord>> {
    return this.observe("action", async () => {
      requireReference(input.leaseToken, "lease token"); const until = leaseEnd(input.now, input.leaseMs);
      const write = await this.statement(`UPDATE outbox_actions SET state = 'leased', lease_token = ?, lease_until = ?, attempts = attempts + 1, updated_at = ?
        WHERE action_key = ? AND state IN ('pending', 'failed') AND available_at <= ?
        AND (kind <> 'fulfill' OR EXISTS (SELECT 1 FROM orders o JOIN revisions r ON r.order_id = o.id WHERE o.id = outbox_actions.order_id
          AND r.id = outbox_actions.revision_id AND o.stop_billable_at IS NULL AND o.refund_state = 'none' AND o.content_state = 'active'
          AND r.deletion_generation = o.deletion_generation AND r.status IN ('queued', 'running')))
        AND (kind <> 'refund' OR EXISTS (SELECT 1 FROM orders WHERE id = outbox_actions.order_id AND dispute_state IN ('none', 'won')))`,
      input.leaseToken, until, input.now, input.actionKey, input.now).run();
      const action = await this.getAction(input.actionKey);
      return action?.state === "leased" && action.leaseToken === input.leaseToken && (action.leaseUntil ?? 0) > input.now ? result(action, write.meta.changes > 0) : reject("action_unavailable");
    });
  }
  async completeAction(input: { actionKey: string; leaseToken: string; now: number }): Promise<MutationResult<ActionRecord>> {
    return this.observe("action", async () => {
      checkedTime(input.now);
      const write = await this.statement(`UPDATE outbox_actions SET state = 'completed', updated_at = ? WHERE action_key = ?
        AND state = 'leased' AND lease_token = ? AND lease_until >= ?`, input.now, input.actionKey, input.leaseToken, input.now).run();
      const action = await this.getAction(input.actionKey);
      return action?.state === "completed" && action.leaseToken === input.leaseToken ? result(action, write.meta.changes > 0) : reject("stale_action_lease");
    });
  }
  async markExpiredActionLeases(now: number, limit = 50): Promise<number> {
    checkedTime(now); requireSafeInteger(limit, "page size", 1); if (limit > 100) throw new Error("Page too large");
    const write = await this.statement(`UPDATE outbox_actions SET state = 'unknown', updated_at = ? WHERE action_key IN
      (SELECT action_key FROM outbox_actions WHERE state = 'leased' AND lease_until < ? ORDER BY lease_until, action_key LIMIT ?)`, now, now, limit).run();
    return write.meta.changes;
  }
  async reconcileAction(input: { actionKey: string; outcome: "completed" | "retry"; now: number }): Promise<MutationResult<ActionRecord>> {
    return this.observe("action", async () => {
      checkedTime(input.now);
      const write = await this.statement(`UPDATE outbox_actions SET state = ?, lease_token = NULL, lease_until = NULL, available_at = ?, updated_at = ?
        WHERE action_key = ? AND state = 'unknown'`, input.outcome === "retry" ? "pending" : "completed", input.now, input.now, input.actionKey).run();
      const action = await this.getAction(input.actionKey);
      return action && write.meta.changes > 0 ? result(action, true) : reject("action_not_uncertain");
    });
  }

  async configureProviderLimit(provider: string, maxConcurrency: number): Promise<void> {
    requireReference(provider, "provider"); requireSafeInteger(maxConcurrency, "provider capacity");
    await this.statement(`INSERT INTO provider_limits VALUES (?, ?) ON CONFLICT(provider) DO UPDATE SET max_concurrency = excluded.max_concurrency`, provider, maxConcurrency).run();
  }

  async claimProviderAttempt(input: { actionKey: string; revisionId: string; provider: string; estimatedCostMicros: number; leaseToken: string; leaseMs: number; now: number }): Promise<MutationResult<ProviderAttemptRecord>> {
    return this.observe("provider", async () => {
      for (const ref of [input.actionKey, input.provider, input.leaseToken]) requireReference(ref, "provider action");
      requireSafeInteger(input.estimatedCostMicros, "provider cost reservation");
      const until = leaseEnd(input.now, input.leaseMs); const id = crypto.randomUUID();
      const writes = await this.db.batch([
        this.statement(`INSERT OR IGNORE INTO provider_attempts (id, action_key, order_id, revision_id, attempt_number, provider,
          status, lease_token, lease_until, estimated_cost_micros, deletion_generation, started_at)
          SELECT ?, ?, o.id, r.id, COALESCE((SELECT MAX(attempt_number) FROM provider_attempts WHERE action_key = ?), 0) + 1, ?,
          'in_flight', ?, ?, ?, o.deletion_generation, ? FROM revisions r JOIN orders o ON o.id = r.order_id
          JOIN provider_limits p ON p.provider = ? WHERE r.id = ? AND o.payment_state = 'paid' AND o.refund_state = 'none'
          AND o.stop_billable_at IS NULL AND o.content_state = 'active' AND r.deletion_generation = o.deletion_generation
          AND r.status IN ('queued', 'running') AND r.submitted_at <= ? AND r.deadline_at > ?
          AND NOT EXISTS (SELECT 1 FROM provider_attempts WHERE action_key = ? AND (status <> 'failed' OR revision_id <> r.id OR provider <> ?))
          AND (SELECT COUNT(*) FROM provider_attempts WHERE action_key = ?) < json_extract(o.policy_json, '$.maxAttemptsPerAction')
          AND (SELECT COUNT(*) FROM provider_leases WHERE provider = p.provider) < p.max_concurrency
          AND COALESCE((SELECT SUM(COALESCE(actual_cost_micros, estimated_cost_micros)) FROM provider_attempts WHERE order_id = o.id), 0) + ? <= json_extract(o.policy_json, '$.maxProductionCostMicros')`,
        id, input.actionKey, input.actionKey, input.provider, input.leaseToken, until, input.estimatedCostMicros, input.now,
        input.provider, input.revisionId, input.now, input.now, input.actionKey, input.provider, input.actionKey, input.estimatedCostMicros),
        this.statement(`INSERT OR IGNORE INTO provider_leases SELECT lease_token, id, provider, 'held', lease_until
          FROM provider_attempts WHERE id = ? AND lease_token = ? AND status = 'in_flight'`, id, input.leaseToken),
        this.statement(`UPDATE revisions SET status = 'running' WHERE id = ? AND status = 'queued'
          AND EXISTS (SELECT 1 FROM provider_attempts WHERE id = ? AND revision_id = revisions.id)`, input.revisionId, id),
        this.statement(`UPDATE orders SET fulfillment_state = 'running', updated_at = ? WHERE latest_revision_id = ?
          AND EXISTS (SELECT 1 FROM provider_attempts WHERE id = ? AND order_id = orders.id)`, input.now, input.revisionId, id),
      ]);
      const row = await this.statement(`SELECT ${ATTEMPT_COLUMNS} FROM provider_attempts WHERE action_key = ? ORDER BY attempt_number DESC LIMIT 1`, input.actionKey).first<ProviderAttemptRecord>();
      if (row?.revisionId===input.revisionId && row.provider===input.provider) {
        if (row.id === id) return result(row, (writes[0]?.meta.changes ?? 0) > 0);
        if (row.status === "succeeded" || (row.leaseToken === input.leaseToken && row.status === "in_flight" && row.leaseUntil > input.now)) return result(row, false);
        if (row.status === 'unknown' || row.status === 'in_flight') return reject('provider_outcome_unknown');
      } else if (row) return reject('provider_work_stopped');
      // Only rejected admission pays for this diagnostic read; success remains one batch/read.
      const guard=await this.statement(`SELECT o.payment_state AS paymentState,o.refund_state AS refundState,o.stop_billable_at AS stoppedAt,
        o.content_state AS contentState,o.deletion_generation AS orderGeneration,r.deletion_generation AS revisionGeneration,r.status,
        r.submitted_at AS submittedAt,r.deadline_at AS deadlineAt,p.max_concurrency AS maxConcurrency,
        json_extract(o.policy_json,'$.maxAttemptsPerAction') AS maxAttempts,json_extract(o.policy_json,'$.maxProductionCostMicros') AS maxCost,
        (SELECT COUNT(*) FROM provider_attempts WHERE action_key=?) AS attempts,
        (SELECT COUNT(*) FROM provider_leases WHERE provider=?) AS held,
        COALESCE((SELECT SUM(COALESCE(actual_cost_micros,estimated_cost_micros)) FROM provider_attempts WHERE order_id=o.id),0) AS usedCost
        FROM revisions r JOIN orders o ON o.id=r.order_id LEFT JOIN provider_limits p ON p.provider=? WHERE r.id=?`,input.actionKey,input.provider,input.provider,input.revisionId)
        .first<{paymentState:string;refundState:string;stoppedAt:number|null;contentState:string;orderGeneration:number;revisionGeneration:number;status:string;
          submittedAt:number;deadlineAt:number;maxConcurrency:number|null;maxAttempts:number;maxCost:number;attempts:number;held:number;usedCost:number}>();
      if (!guard || guard.paymentState!=='paid' || guard.refundState!=='none' || guard.stoppedAt!==null || guard.contentState!=='active'
        || guard.orderGeneration!==guard.revisionGeneration || !['queued','running'].includes(guard.status) || guard.submittedAt>input.now || guard.deadlineAt<=input.now) return reject('provider_work_stopped');
      if (guard.maxConcurrency===null) return reject('provider_not_configured');
      if (guard.attempts>=guard.maxAttempts) return reject('provider_attempts_exhausted');
      if (guard.usedCost+input.estimatedCostMicros>guard.maxCost) return reject('provider_budget_exhausted');
      if (guard.held>=guard.maxConcurrency) return reject('provider_capacity_busy');
      return reject('provider_work_stopped');
    });
  }

  async finishProviderAttempt(input: { attemptId: string; leaseToken: string; status: "succeeded" | "failed" | "unknown"; providerRef?: string; outputRef?: string; actualCostMicros?: number; now: number }): Promise<MutationResult<ProviderAttemptRecord>> {
    return this.observe("provider", async () => {
      checkedTime(input.now);
      if (input.actualCostMicros !== undefined) requireSafeInteger(input.actualCostMicros, "measured provider cost");
      if (input.status === "unknown" && input.actualCostMicros !== undefined) return reject("uncertain_cost_must_remain_reserved");
      if (input.status === "succeeded" && !input.outputRef) return reject("durable_output_required");
      if (input.outputRef && (input.outputRef.length > 512 || /[\u0000-\u001f]/.test(input.outputRef))) return reject("invalid_output_reference");
      const writes = await this.db.batch([
        this.statement(`UPDATE provider_attempts SET status = ?, provider_ref = COALESCE(provider_ref, ?), output_ref = ?,
          actual_cost_micros = ?, finished_at = CASE WHEN ? = 'unknown' THEN NULL ELSE ? END
          WHERE id = ? AND lease_token = ? AND status = 'in_flight' AND lease_until >= ?
          AND (provider_ref IS NULL OR provider_ref = ?)`, input.status, input.providerRef ?? null, input.outputRef ?? null,
        input.actualCostMicros ?? null, input.status, input.now, input.attemptId, input.leaseToken, input.now, input.providerRef ?? null),
        this.statement(`DELETE FROM provider_leases WHERE attempt_id = ? AND EXISTS
          (SELECT 1 FROM provider_attempts WHERE id = ? AND lease_token = ? AND status IN ('succeeded', 'failed'))`, input.attemptId, input.attemptId, input.leaseToken),
        this.statement(`UPDATE provider_leases SET state = 'uncertain' WHERE attempt_id = ? AND EXISTS
          (SELECT 1 FROM provider_attempts WHERE id = ? AND lease_token = ? AND status = 'unknown')`, input.attemptId, input.attemptId, input.leaseToken),
      ]);
      const attempt = await this.getProviderAttempt(input.attemptId);
      return attempt?.leaseToken === input.leaseToken && attempt.status === input.status
        && (input.outputRef === undefined || attempt.outputRef === input.outputRef)
        && (input.providerRef === undefined || attempt.providerRef === input.providerRef)
        && (input.actualCostMicros === undefined || attempt.actualCostMicros === input.actualCostMicros)
        ? result(attempt, (writes[0]?.meta.changes ?? 0) > 0) : reject("stale_provider_lease");
    });
  }

  async markExpiredProviderLeases(now: number, limit = 50): Promise<number> {
    checkedTime(now); requireSafeInteger(limit, "page size", 1); if (limit > 100) throw new Error("Page too large");
    const writes = await this.db.batch([
      this.statement(`UPDATE provider_attempts SET status = 'unknown' WHERE id IN
        (SELECT id FROM provider_attempts WHERE status = 'in_flight' AND lease_until < ? ORDER BY lease_until, id LIMIT ?)`, now, limit),
      this.statement(`UPDATE provider_leases SET state = 'uncertain' WHERE token IN (SELECT l.token FROM provider_leases l JOIN provider_attempts a ON a.id = l.attempt_id
        WHERE a.status = 'unknown' AND l.state = 'held' ORDER BY l.expires_at, l.token LIMIT ?)`, limit),
    ]);
    return writes[0]?.meta.changes ?? 0;
  }

  /** Only call after verifying the original provider result; expiry alone is not proof. */
  async reconcileProviderAttempt(input: { attemptId: string; status: "succeeded" | "failed"; providerRef?: string; outputRef?: string; actualCostMicros?: number; now: number }): Promise<MutationResult<ProviderAttemptRecord>> {
    return this.observe("provider", async () => {
      checkedTime(input.now); if (input.actualCostMicros !== undefined) requireSafeInteger(input.actualCostMicros, "measured provider cost");
      if (input.status === "succeeded" && !input.outputRef) return reject("durable_output_required");
      if (input.outputRef && (input.outputRef.length > 512 || /[\u0000-\u001f]/.test(input.outputRef))) return reject("invalid_output_reference");
      const writes = await this.db.batch([
        this.statement(`UPDATE provider_attempts SET status = ?, provider_ref = COALESCE(provider_ref, ?), output_ref = ?, actual_cost_micros = ?, finished_at = ?
          WHERE id = ? AND status = 'unknown' AND (provider_ref IS NULL OR provider_ref = ?)`, input.status, input.providerRef ?? null,
        input.outputRef ?? null, input.actualCostMicros ?? null, input.now, input.attemptId, input.providerRef ?? null),
        this.statement(`DELETE FROM provider_leases WHERE attempt_id = ? AND EXISTS (SELECT 1 FROM provider_attempts WHERE id = ? AND status IN ('succeeded', 'failed'))`, input.attemptId, input.attemptId),
      ]);
      const attempt = await this.getProviderAttempt(input.attemptId);
      return attempt?.status === input.status
        && (input.providerRef === undefined || attempt.providerRef === input.providerRef)
        && (input.outputRef === undefined || attempt.outputRef === input.outputRef)
        && (input.actualCostMicros === undefined || attempt.actualCostMicros === input.actualCostMicros)
        ? result(attempt, (writes[0]?.meta.changes ?? 0) > 0) : reject("provider_reconciliation_conflict");
    });
  }

  async listArtifacts(revisionId: string): Promise<readonly ArtifactRecord[]> {
    return (await this.statement(`SELECT ${ARTIFACT_COLUMNS} FROM artifact_records WHERE revision_id = ? ORDER BY child_slot, kind`, revisionId).all<ArtifactRecord>()).results;
  }
  async recordArtifact(input: ArtifactRecord & { now: number }): Promise<MutationResult<ArtifactRecord>> {
    return this.observe("artifact", async () => {
      checkedTime(input.now); checkedTime(input.verifiedAt); requireDigest(input.sha256);
      requireSafeInteger(input.byteLength, "artifact length", 1); requireSafeInteger(input.childSlot, "child slot");
      requireSafeInteger(input.deletionGeneration, "deletion generation");
      if (input.verifiedAt > input.now || input.objectKey.length === 0 || input.objectKey.length > 512 || /[\u0000-\u001f]/.test(input.objectKey)) return reject("invalid_artifact_metadata");
      const write = await this.statement(`INSERT OR IGNORE INTO artifact_records
        (revision_id, child_slot, kind, object_key, sha256, byte_length, mime_type, verified_at, deletion_generation)
        SELECT r.id, ?, ?, ?, ?, ?, ?, ?, ? FROM revisions r JOIN orders o ON o.id = r.order_id
        WHERE r.id = ? AND ? < r.child_count AND r.status IN ('queued', 'running') AND o.content_state = 'active'
        AND r.deletion_generation = o.deletion_generation AND o.deletion_generation = ? AND r.submitted_at <= ?`,
      input.childSlot, input.kind, input.objectKey, input.sha256, input.byteLength, input.mimeType, input.verifiedAt, input.deletionGeneration,
      input.revisionId, input.childSlot, input.deletionGeneration, input.verifiedAt).run();
      const artifact = (await this.listArtifacts(input.revisionId)).find((item) => item.childSlot === input.childSlot && item.kind === input.kind);
      const revision = await this.getRevision(input.revisionId);
      const order = revision ? await this.getOrder(revision.orderId) : null;
      if (!artifact || artifact.objectKey !== input.objectKey || artifact.sha256 !== input.sha256 || artifact.byteLength !== input.byteLength
        || artifact.mimeType !== input.mimeType || artifact.deletionGeneration !== input.deletionGeneration
        || order?.contentState !== "active" || order.deletionGeneration !== input.deletionGeneration) return reject("artifact_conflict_or_deleted");
      return result(artifact, write.meta.changes > 0);
    });
  }

  async publishRevision(input: { revisionId: string; manifestHash: string; accessVerifiedAt: number; now: number }): Promise<MutationResult<RevisionRecord>> {
    return this.observe("publication", async () => {
      requireDigest(input.manifestHash); checkedTime(input.now); checkedTime(input.accessVerifiedAt);
      if (input.accessVerifiedAt > input.now) return reject("future_access_evidence");
      const writes = await this.db.batch([
        this.statement(`INSERT OR IGNORE INTO artifact_manifests (revision_id, manifest_hash, asset_count, access_verified_at, published_at, deletion_generation)
          SELECT r.id, ?, r.child_count * 3, ?, ?, r.deletion_generation FROM revisions r JOIN orders o ON o.id = r.order_id
          WHERE r.id = ? AND r.status IN ('queued', 'running') AND o.content_state = 'active' AND r.deletion_generation = o.deletion_generation
          AND r.submitted_at <= ? AND (SELECT COUNT(*) FROM artifact_records WHERE revision_id = r.id AND deletion_generation = r.deletion_generation) = r.child_count * 3
          AND NOT EXISTS (SELECT 1 FROM artifact_records WHERE revision_id = r.id AND (child_slot >= r.child_count OR verified_at > ?))`,
        input.manifestHash, input.accessVerifiedAt, input.now, input.revisionId, input.accessVerifiedAt, input.accessVerifiedAt),
        this.statement(`UPDATE revisions SET status = 'ready', ready_at = ? WHERE id = ? AND status IN ('queued', 'running')
          AND EXISTS (SELECT 1 FROM artifact_manifests m JOIN orders o ON o.id = revisions.order_id
            WHERE m.revision_id = revisions.id AND m.manifest_hash = ? AND m.published_at = ? AND o.content_state = 'active' AND o.deletion_generation = revisions.deletion_generation)`,
        input.now, input.revisionId, input.manifestHash, input.now),
        this.statement(`UPDATE orders SET active_revision_id = ?, initial_ready_at = COALESCE(initial_ready_at, ?),
          fulfillment_state = CASE WHEN latest_revision_id = ? THEN 'ready' ELSE fulfillment_state END, updated_at = ?
          WHERE id = (SELECT order_id FROM revisions WHERE id = ? AND status = 'ready') AND content_state = 'active'
          AND EXISTS (SELECT 1 FROM artifact_manifests WHERE revision_id = ? AND manifest_hash = ?)
          AND (active_revision_id IS NULL OR (SELECT sequence FROM revisions WHERE id = ?) >= (SELECT sequence FROM revisions WHERE id = active_revision_id))`,
        input.revisionId, input.now, input.revisionId, input.now, input.revisionId, input.revisionId, input.manifestHash, input.revisionId),
        this.statement(`INSERT OR IGNORE INTO outbox_actions (action_key, order_id, revision_id, kind, available_at, created_at, updated_at)
          SELECT 'ready:' || r.id, r.order_id, r.id, 'notify_ready', ?, ?, ? FROM revisions r JOIN orders o ON o.id = r.order_id
          JOIN artifact_manifests m ON m.revision_id = r.id WHERE r.id = ? AND r.status = 'ready' AND m.manifest_hash = ?
          AND o.content_state = 'active' AND r.deletion_generation = o.deletion_generation`, input.now, input.now, input.now, input.revisionId, input.manifestHash),
        this.statement(`INSERT OR IGNORE INTO ledger_events SELECT 'ready:' || r.id, r.order_id, r.id, 'revision_ready', r.ready_at
          FROM revisions r JOIN artifact_manifests m ON m.revision_id = r.id WHERE r.id = ? AND r.status = 'ready' AND m.manifest_hash = ?`, input.revisionId, input.manifestHash),
      ]);
      const revision = await this.getRevision(input.revisionId);
      const manifest = await this.statement(`SELECT manifest_hash AS hash FROM artifact_manifests WHERE revision_id = ?`, input.revisionId).first<{hash: string}>();
      const order = revision ? await this.getOrder(revision.orderId) : null;
      if (!revision || revision.status !== "ready" || manifest?.hash !== input.manifestHash || order?.contentState !== "active"
        || order.deletionGeneration !== revision.deletionGeneration) return reject("incomplete_or_stale_manifest");
      // The independent reconciler covers a crash between publication and this check.
      await this.ensureDeadlineRefund({ orderId: revision.orderId, now: input.now });
      return result(revision, (writes[1]?.meta.changes ?? 0) > 0);
    });
  }

  private refundFollowupStatements(orderId: string, now: number): D1PreparedStatement[] {
    return [
      this.statement(`UPDATE orders SET refund_state = (SELECT state FROM refund_obligations WHERE order_id = orders.id),
        stop_billable_at = COALESCE(stop_billable_at, ?), updated_at = ? WHERE id = ? AND EXISTS (SELECT 1 FROM refund_obligations WHERE order_id = orders.id)`, now, now, orderId),
      this.statement(`UPDATE outbox_actions SET state = 'cancelled', updated_at = ? WHERE order_id = ? AND kind = 'fulfill'
        AND state IN ('pending', 'failed', 'unknown') AND EXISTS (SELECT 1 FROM refund_obligations WHERE order_id = ?)`, now, orderId, orderId),
      this.statement(`INSERT OR IGNORE INTO outbox_actions (action_key, order_id, kind, available_at, created_at, updated_at)
        SELECT 'refund:' || order_id, order_id, 'refund', ?, ?, ? FROM refund_obligations WHERE order_id = ?`, now, now, now, orderId),
      this.statement(`INSERT OR IGNORE INTO ledger_events SELECT 'refund-owed:' || order_id, order_id, NULL, 'refund_obligation', created_at
        FROM refund_obligations WHERE order_id = ?`, orderId),
    ];
  }

  async ensureDeadlineRefund(input: { orderId: string; now: number }): Promise<MutationResult<RefundRecord>> {
    return this.observe("refund", async () => {
      checkedTime(input.now);
      const writes = await this.db.batch([
        this.statement(`INSERT OR IGNORE INTO refund_obligations (order_id, reason, evidence_ref, amount_minor, currency, payment_ref, idempotency_key, state, created_at, updated_at)
          SELECT o.id, 'deadline_missed', 'deadline:' || r.id, o.amount_minor - o.credited_minor, o.currency, o.payment_ref,
          'refund:' || o.id, 'eligible', ?, ? FROM orders o JOIN revisions r ON r.order_id = o.id
          WHERE o.id = ? AND o.payment_ref IS NOT NULL AND o.payment_state IN ('paid', 'disputed') AND o.credited_minor < o.amount_minor
          AND o.financial_review_required=0
          AND (r.status <> 'cancelled' OR r.terminal_at >= r.deadline_at)
          AND r.submitted_at <= ? AND ((r.ready_at IS NULL AND r.deadline_at < ?) OR (r.ready_at > r.deadline_at AND r.ready_at <= ?))
          ORDER BY r.sequence LIMIT 1`, input.now, input.now, input.orderId, input.now, input.now, input.now),
        ...this.refundFollowupStatements(input.orderId, input.now),
      ]);
      const refund = await this.getRefund(input.orderId);
      return refund ? result(refund, (writes[0]?.meta.changes ?? 0) > 0) : reject("no_confirmed_deadline_failure");
    });
  }

  /** Policy verification (including statutory authority) precedes this server-only command. */
  async createVerifiedRefund(input: { orderId: string; reason: Exclude<RefundRecord["reason"], "deadline_missed">; evidenceRef: string; now: number }): Promise<MutationResult<RefundRecord>> {
    return this.observe("refund", async () => {
      checkedTime(input.now); requireReference(input.evidenceRef, "refund evidence");
      const writes = await this.db.batch([
        this.statement(`INSERT OR IGNORE INTO refund_obligations (order_id, reason, evidence_ref, amount_minor, currency, payment_ref, idempotency_key, state, created_at, updated_at)
          SELECT id, ?, ?, amount_minor - credited_minor, currency, payment_ref, 'refund:' || id, 'eligible', ?, ? FROM orders
          WHERE id = ? AND payment_ref IS NOT NULL AND payment_state IN ('paid', 'disputed') AND credited_minor < amount_minor`,
        input.reason, input.evidenceRef, input.now, input.now, input.orderId),
        ...this.refundFollowupStatements(input.orderId, input.now),
      ]);
      const refund = await this.getRefund(input.orderId);
      return refund ? result(refund, (writes[0]?.meta.changes ?? 0) > 0) : reject("no_refundable_payment");
    });
  }

  /** Positive active-asset evidence only; concurrent correction, erasure, credit or dispute invalidates admission. */
  async createVerifiedDeliveryRefund(input: {orderId:string;expectedActiveRevisionId:string;expectedDeletionGeneration:number;evidenceRef:string;now:number}): Promise<MutationResult<RefundRecord>> {
    return this.observe('refund',async()=>{
      checkedTime(input.now); requireReference(input.evidenceRef,'delivery evidence');
      requireSafeInteger(input.expectedDeletionGeneration,'deletion generation');
      const writes=await this.db.batch([
        this.statement(`INSERT OR IGNORE INTO refund_obligations(order_id,reason,evidence_ref,amount_minor,currency,payment_ref,idempotency_key,state,created_at,updated_at)
          SELECT o.id,'terminal_failure',?,o.amount_minor,o.currency,o.payment_ref,'refund:'||o.id,'eligible',?,?
          FROM orders o JOIN revisions r ON r.id=o.active_revision_id WHERE o.id=? AND r.id=? AND r.order_id=o.id AND r.status='ready'
          AND o.deletion_generation=? AND r.deletion_generation=o.deletion_generation AND o.content_state='active'
          AND o.payment_state='paid' AND o.payment_ref IS NOT NULL AND o.dispute_state IN ('none','won')
          AND o.financial_review_required=0 AND o.credited_minor=0 AND o.refund_state='none' AND o.stop_billable_at IS NULL
          AND o.initial_ready_at IS NOT NULL AND ? >= r.ready_at AND ? < o.initial_ready_at+json_extract(o.policy_json,'$.accessWindowMs')
          AND NOT EXISTS (SELECT 1 FROM revisions WHERE order_id=o.id AND status IN ('queued','running'))
          AND NOT EXISTS (SELECT 1 FROM provider_attempts WHERE order_id=o.id AND status IN ('unknown','in_flight'))`,
          input.evidenceRef,input.now,input.now,input.orderId,input.expectedActiveRevisionId,input.expectedDeletionGeneration,input.now,input.now),
        ...this.refundFollowupStatements(input.orderId,input.now),
      ]);
      const refund=await this.getRefund(input.orderId);
      return refund ? result(refund,(writes[0]?.meta.changes ?? 0)>0) : reject('delivery_refund_state_changed');
    });
  }

  async claimRefund(input: { orderId: string; leaseToken: string; leaseMs: number; now: number }): Promise<MutationResult<RefundRecord>> {
    return this.observe("refund", async () => {
      const until = leaseEnd(input.now, input.leaseMs); requireReference(input.leaseToken, "refund lease");
      const writes = await this.db.batch([
        this.statement(`UPDATE refund_obligations SET state = 'requested', lease_token = ?, lease_until = ?, attempts = attempts + 1, updated_at = ?
          WHERE order_id = ? AND state IN ('eligible', 'failed') AND outcome_unknown = 0 AND EXISTS (SELECT 1 FROM orders o
            WHERE o.id = refund_obligations.order_id AND o.dispute_state IN ('none', 'won') AND o.payment_state = 'paid' AND o.financial_review_required=0
            AND o.amount_minor - o.credited_minor >= refund_obligations.amount_minor AND o.payment_ref = refund_obligations.payment_ref)`,
        input.leaseToken, until, input.now, input.orderId),
        this.statement(`UPDATE orders SET refund_state = 'requested', updated_at = ? WHERE id = ?
          AND EXISTS (SELECT 1 FROM refund_obligations WHERE order_id = ? AND state = 'requested' AND lease_token = ?)`, input.now, input.orderId, input.orderId, input.leaseToken),
      ]);
      const refund = await this.getRefund(input.orderId);
      return refund?.state === "requested" && !refund.outcomeUnknown && refund.leaseToken === input.leaseToken && (refund.leaseUntil ?? 0) > input.now
        ? result(refund, (writes[0]?.meta.changes ?? 0) > 0) : reject("refund_requires_reconciliation");
    });
  }

  async markExpiredRefundLeases(now: number, limit = 50): Promise<number> {
    checkedTime(now); requireSafeInteger(limit, "page size", 1); if (limit > 100) throw new Error("Page too large");
    const write = await this.statement(`UPDATE refund_obligations SET outcome_unknown = 1, updated_at = ?
      WHERE order_id IN (SELECT order_id FROM refund_obligations WHERE state = 'requested' AND outcome_unknown = 0 AND lease_until < ? ORDER BY lease_until, order_id LIMIT ?)`, now, now, limit).run();
    return write.meta.changes;
  }

  /** Verified cumulative credits include every external credit for the original payment. */
  async reconcileRefund(input: { orderId: string; providerRef?: string; state: "pending" | "succeeded" | "failed" | "unknown"; creditedMinor: number; now: number }): Promise<MutationResult<RefundRecord>> {
    return this.observe("refund", async () => {
      checkedTime(input.now); requireSafeInteger(input.creditedMinor, "credited amount");
      if (input.providerRef) requireReference(input.providerRef, "provider refund");
      if (input.state === "succeeded" && !input.providerRef) return reject("refund_reference_required");
      const state = input.state === "unknown" ? "requested" : input.state;
      const writes = await this.db.batch([
        this.statement(`UPDATE refund_obligations SET state = ?, outcome_unknown = ?, provider_ref = COALESCE(provider_ref, ?),
          succeeded_at = CASE WHEN ? = 'succeeded' THEN ? ELSE NULL END, updated_at = ?
          WHERE order_id = ? AND state IN ('eligible', 'requested', 'pending', 'failed') AND (provider_ref IS NULL OR provider_ref = ?)
          AND EXISTS (SELECT 1 FROM orders o WHERE o.id = refund_obligations.order_id AND ? BETWEEN o.credited_minor AND o.amount_minor
            AND (? <> 'succeeded' OR ? = o.amount_minor))`, state, Number(input.state === "unknown"), input.providerRef ?? null,
        state, input.now, input.now, input.orderId, input.providerRef ?? null, input.creditedMinor, state, input.creditedMinor),
        this.statement(`UPDATE orders SET credited_minor = ?, refund_state = ?, updated_at = ? WHERE id = ?
          AND EXISTS (SELECT 1 FROM refund_obligations WHERE order_id = ? AND state = ? AND outcome_unknown = ?
            AND (? IS NULL OR provider_ref = ?)) AND ? BETWEEN credited_minor AND amount_minor`, input.creditedMinor, state, input.now,
        input.orderId, input.orderId, state, Number(input.state === "unknown"), input.providerRef ?? null, input.providerRef ?? null, input.creditedMinor),
        this.statement(`INSERT OR IGNORE INTO ledger_events SELECT 'refund-succeeded:' || order_id, order_id, NULL, 'refund_succeeded', succeeded_at
          FROM refund_obligations WHERE order_id = ? AND state = 'succeeded'`, input.orderId),
        this.statement(`INSERT OR IGNORE INTO outbox_actions (action_key, order_id, kind, available_at, created_at, updated_at)
          SELECT 'refund-notice:' || order_id, order_id, 'notify_refund', ?, ?, ? FROM refund_obligations WHERE order_id = ? AND state = 'succeeded'`,
        input.now, input.now, input.now, input.orderId),
      ]);
      const refund = await this.getRefund(input.orderId);
      const order = await this.getOrder(input.orderId);
      if (!refund || refund.state !== state || refund.outcomeUnknown !== (input.state === "unknown") || (input.providerRef && refund.providerRef !== input.providerRef)
        || order?.creditedMinor !== input.creditedMinor) return reject("refund_evidence_conflict");
      return result(refund, (writes[0]?.meta.changes ?? 0) > 0);
    });
  }

  async recordVerifiedDispute(input: { orderId: string; state: "open" | "won" | "lost"; creditedMinor: number; now: number }): Promise<MutationResult<OrderRecord>> {
    return this.observe("payment", async () => {
      checkedTime(input.now); requireSafeInteger(input.creditedMinor, "credited amount");
      const write = await this.statement(`UPDATE orders SET dispute_state = ?, payment_state = CASE WHEN ? = 'won' THEN 'paid' ELSE 'disputed' END,
        credited_minor = ?, updated_at = ? WHERE id = ? AND payment_ref IS NOT NULL AND ? BETWEEN credited_minor AND amount_minor`,
      input.state, input.state, input.creditedMinor, input.now, input.orderId, input.creditedMinor).run();
      const order = await this.getOrder(input.orderId);
      return order && write.meta.changes > 0 ? result(order, true) : reject("dispute_evidence_conflict");
    });
  }

  /** Authoritative aggregate credits/disputes, including credits created outside this application. */
  async recordVerifiedExternalCredit(input: {orderId: string; creditedMinor: number; disputeState: OrderRecord["disputeState"]; evidenceRef: string; now: number}): Promise<MutationResult<OrderRecord>> {
    return this.observe("payment", async () => {
      checkedTime(input.now); requireSafeInteger(input.creditedMinor, "cumulative credit"); requireReference(input.evidenceRef, "financial evidence");
      if (!["none","open","won","lost"].includes(input.disputeState)) return reject("invalid_dispute_evidence");
      const before=await this.getOrder(input.orderId);
      if (!before?.paymentRef || input.creditedMinor<before.creditedMinor || input.creditedMinor>before.amountMinor) return reject('financial_evidence_conflict');
      // An external credit cannot erase a delivery failure that was already owed.
      await this.ensureDeadlineRefund({orderId:input.orderId,now:input.now});
      const writes = await this.db.batch([
        this.statement(`UPDATE orders SET credited_minor=?,dispute_state=?,payment_state=CASE WHEN ? IN ('open','lost') THEN 'disputed' ELSE 'paid' END,
          financial_review_required=CASE WHEN ?>0 THEN 1 ELSE financial_review_required END,
          stop_billable_at=CASE WHEN ?>0 THEN COALESCE(stop_billable_at,?) ELSE stop_billable_at END,updated_at=?
          WHERE id=? AND payment_ref IS NOT NULL AND ? BETWEEN credited_minor AND amount_minor`, input.creditedMinor,input.disputeState,input.disputeState,
          input.creditedMinor,input.creditedMinor,input.now,input.now,input.orderId,input.creditedMinor),
        this.statement(`UPDATE revisions SET status='cancelled',terminal_reason='external_credit',terminal_at=? WHERE order_id=? AND status IN ('queued','running')
          AND EXISTS (SELECT 1 FROM orders WHERE id=revisions.order_id AND credited_minor=? AND credited_minor>0 AND financial_review_required=1)`,input.now,input.orderId,input.creditedMinor),
        this.statement(`UPDATE orders SET fulfillment_state='cancelled' WHERE id=? AND EXISTS
          (SELECT 1 FROM revisions WHERE id=orders.latest_revision_id AND status='cancelled')`,input.orderId),
        this.statement(`UPDATE outbox_actions SET state='cancelled',updated_at=? WHERE order_id=? AND kind='fulfill' AND state<>'completed'
          AND EXISTS (SELECT 1 FROM orders WHERE id=outbox_actions.order_id AND credited_minor=? AND credited_minor>0 AND financial_review_required=1)`,input.now,input.orderId,input.creditedMinor),
        this.statement(`INSERT OR IGNORE INTO ledger_events SELECT ?,id,NULL,'external_financial_evidence',? FROM orders
          WHERE id=? AND credited_minor=? AND dispute_state=?`, `finance:${input.evidenceRef}`,input.now,input.orderId,input.creditedMinor,input.disputeState),
      ]);
      const order = await this.getOrder(input.orderId);
      return order?.creditedMinor===input.creditedMinor && order.disputeState===input.disputeState ? result(order,(writes[4]?.meta.changes ?? 0)>0) : reject("financial_evidence_conflict");
    });
  }

  /** Conservatively retain capacity through the correction/access obligation or a completed refund. */
  async releaseSettledCapacity(input: { orderId: string; now: number }): Promise<MutationResult<string>> {
    return this.observe("checkout", async () => {
      checkedTime(input.now);
      const write = await this.statement(`UPDATE checkout_reservations SET capacity_released_at = ?, updated_at = ? WHERE order_id = ?
        AND status = 'paid' AND capacity_released_at IS NULL AND EXISTS (SELECT 1 FROM orders o WHERE o.id = checkout_reservations.order_id
          AND (o.refund_state = 'succeeded' OR o.credited_minor=o.amount_minor OR (o.initial_ready_at IS NOT NULL
            AND ? > o.initial_ready_at + MAX(json_extract(o.policy_json, '$.correctionWindowMs'), json_extract(o.policy_json, '$.accessWindowMs'))))
          AND NOT EXISTS (SELECT 1 FROM revisions WHERE order_id = o.id AND status IN ('queued', 'running') AND o.refund_state <> 'succeeded')
          AND NOT EXISTS (SELECT 1 FROM provider_attempts WHERE order_id = o.id AND status IN ('in_flight', 'unknown')))`,
      input.now, input.now, input.orderId, input.now).run();
      const checkout = await this.statement(`SELECT capacity_released_at AS releasedAt FROM checkout_reservations WHERE order_id = ?`, input.orderId).first<{releasedAt: number | null}>();
      return checkout?.releasedAt !== null && checkout?.releasedAt !== undefined ? result(input.orderId, write.meta.changes > 0) : reject("obligation_still_reserved");
    });
  }

  async beginDeletion(input: { orderId: string; deletionId: string; scope: "draft" | "content"; externalManifestRef: string; expectedGeneration?: number; targetGeneration?: number; expectedDraftVersion?: number; requestedAt?: number; now: number }): Promise<MutationResult<number>> {
    return this.observe("deletion", async () => {
      checkedTime(input.now); requireReference(input.deletionId, "deletion id");
      if (input.expectedGeneration !== undefined) requireSafeInteger(input.expectedGeneration, "expected deletion generation");
      if (input.targetGeneration !== undefined) requireSafeInteger(input.targetGeneration, "target deletion generation", 1);
      if (input.expectedDraftVersion !== undefined) requireSafeInteger(input.expectedDraftVersion, "expected draft version", 1);
      const requestedAt = input.requestedAt ?? input.now; checkedTime(requestedAt);
      if (requestedAt > input.now) return reject("future_deletion_intent");
      if (!input.externalManifestRef || input.externalManifestRef.length > 512) return reject("external_deletion_manifest_required");
      const writes = await this.db.batch([
        this.statement(`INSERT OR IGNORE INTO deletion_intents (id, order_id, scope, draft_version, external_manifest_ref, generation, state, created_at)
          SELECT ?, id, ?, (SELECT version FROM drafts WHERE order_id=orders.id), ?, COALESCE(?, deletion_generation + 1), 'pending', ? FROM orders WHERE id = ? AND content_state = 'active'
          AND (? IS NULL OR deletion_generation = ?) AND (? IS NULL OR ? > deletion_generation)
          AND (? IS NULL OR EXISTS (SELECT 1 FROM drafts WHERE order_id=orders.id AND version=?))
          AND (? = 'content' OR NOT EXISTS (SELECT 1 FROM revisions WHERE order_id = orders.id))`,
        input.deletionId, input.scope, input.externalManifestRef, input.targetGeneration ?? null, requestedAt, input.orderId,
        input.expectedGeneration ?? null, input.expectedGeneration ?? null, input.targetGeneration ?? null, input.targetGeneration ?? null,
        input.expectedDraftVersion ?? null, input.expectedDraftVersion ?? null, input.scope),
        this.statement(`UPDATE orders SET content_state = 'deleting', deletion_generation = (SELECT generation FROM deletion_intents WHERE id = ?), updated_at = ?
          WHERE id = ? AND EXISTS (SELECT 1 FROM deletion_intents WHERE id = ? AND order_id = orders.id AND scope = ? AND external_manifest_ref = ? AND state = 'pending')`,
        input.deletionId, input.now, input.orderId, input.deletionId, input.scope, input.externalManifestRef),
        this.statement(`UPDATE revisions SET status='cancelled',terminal_reason='content_erasure',
          terminal_at=MAX(submitted_at,(SELECT created_at FROM deletion_intents WHERE id=?))
          WHERE order_id=? AND status IN ('queued','running') AND EXISTS (SELECT 1 FROM deletion_intents d JOIN orders o ON o.id=d.order_id
            WHERE d.id=? AND d.order_id=revisions.order_id AND d.scope='content' AND d.state='pending' AND o.content_state='deleting'
              AND o.deletion_generation=d.generation AND d.external_manifest_ref=?)`, input.deletionId,input.orderId,input.deletionId,input.externalManifestRef),
        this.statement(`UPDATE orders SET fulfillment_state='cancelled' WHERE id=? AND EXISTS
          (SELECT 1 FROM revisions WHERE id=orders.latest_revision_id AND status='cancelled')`,input.orderId),
        this.statement(`UPDATE outbox_actions SET state='cancelled',updated_at=? WHERE order_id=? AND kind='fulfill' AND state<>'completed'
          AND EXISTS (SELECT 1 FROM revisions WHERE id=outbox_actions.revision_id AND status='cancelled')`,input.now,input.orderId),
        this.statement(`INSERT OR IGNORE INTO ledger_events SELECT 'cancelled:'||id,order_id,id,'revision_cancelled',terminal_at FROM revisions
          WHERE order_id=? AND status='cancelled' AND terminal_reason='content_erasure'`,input.orderId),
        this.statement(`INSERT OR IGNORE INTO outbox_actions (action_key, order_id, kind, available_at, created_at, updated_at)
          SELECT 'delete:' || id, order_id, 'delete', ?, ?, ? FROM deletion_intents WHERE id = ? AND order_id = ? AND scope = ? AND external_manifest_ref = ?`,
        input.now, input.now, input.now, input.deletionId, input.orderId, input.scope, input.externalManifestRef),
      ]);
      const deletion = await this.statement(`SELECT generation, scope, external_manifest_ref AS externalRef FROM deletion_intents WHERE id = ? AND order_id = ?`, input.deletionId, input.orderId)
        .first<{generation: number; scope: string; externalRef: string}>();
      return deletion?.scope === input.scope && deletion.externalRef === input.externalManifestRef ? result(deletion.generation, (writes[0]?.meta.changes ?? 0) > 0) : reject("deletion_scope_conflict");
    });
  }

  /** Call after durable external deletion-manifest write and a verified complete object sweep. */
  async completeDeletion(input: { deletionId: string; objectsSwept: boolean; now: number }): Promise<MutationResult<string>> {
    return this.observe("deletion", async () => {
      checkedTime(input.now); if (!input.objectsSwept) return reject("object_sweep_required");
      const guard = `EXISTS (SELECT 1 FROM deletion_intents d JOIN orders o ON o.id = d.order_id WHERE d.id = ? AND d.order_id = orders.id
        AND d.state = 'pending' AND o.content_state = 'deleting' AND o.deletion_generation = d.generation
        AND NOT EXISTS (SELECT 1 FROM provider_attempts WHERE order_id = o.id AND status IN ('in_flight', 'unknown')))`;
      const writes = await this.db.batch([
        this.statement(`UPDATE drafts SET payload_json = NULL, payload_hash = NULL, child_count = NULL, authority_ref = NULL, version = version + 1,
          deletion_generation = (SELECT deletion_generation FROM orders WHERE id = drafts.order_id), saved_at = ?
          WHERE order_id IN (SELECT id FROM orders WHERE ${guard}) AND payload_json IS NOT NULL`, input.now, input.deletionId),
        this.statement(`UPDATE revisions SET payload_json = NULL, payload_hash = NULL,
          status = CASE WHEN status IN ('queued','running') THEN 'cancelled' ELSE status END,
          terminal_at = CASE WHEN ready_at IS NULL THEN COALESCE(terminal_at, ?) ELSE terminal_at END,
          terminal_reason = CASE WHEN ready_at IS NULL THEN COALESCE(terminal_reason, 'content_deleted') ELSE terminal_reason END WHERE order_id IN
          (SELECT id FROM orders WHERE ${guard}) AND EXISTS (SELECT 1 FROM deletion_intents WHERE id = ? AND scope = 'content')`, input.now, input.deletionId, input.deletionId),
        this.statement(`DELETE FROM artifact_records WHERE revision_id IN (SELECT id FROM revisions WHERE order_id IN (SELECT id FROM orders WHERE ${guard}))
          AND EXISTS (SELECT 1 FROM deletion_intents WHERE id = ? AND scope = 'content')`, input.deletionId, input.deletionId),
        this.statement(`DELETE FROM artifact_manifests WHERE revision_id IN (SELECT id FROM revisions WHERE order_id IN (SELECT id FROM orders WHERE ${guard}))
          AND EXISTS (SELECT 1 FROM deletion_intents WHERE id = ? AND scope = 'content')`, input.deletionId, input.deletionId),
        this.statement(`UPDATE orders SET content_state = CASE WHEN (SELECT scope FROM deletion_intents WHERE id = ?) = 'draft' THEN 'active' ELSE 'deleted' END,
          personalization_state = CASE WHEN latest_revision_id IS NULL THEN 'not_started' ELSE personalization_state END,
          active_revision_id = NULL, updated_at = ? WHERE ${guard}`, input.deletionId, input.now, input.deletionId),
        this.statement(`UPDATE deletion_intents SET state = 'completed', completed_at = ? WHERE id = ? AND state = 'pending'
          AND EXISTS (SELECT 1 FROM orders WHERE id = deletion_intents.order_id AND deletion_generation = deletion_intents.generation
            AND content_state = CASE WHEN deletion_intents.scope = 'draft' THEN 'active' ELSE 'deleted' END)`, input.now, input.deletionId),
      ]);
      const deletion = await this.statement(`SELECT order_id AS orderId, state FROM deletion_intents WHERE id = ?`, input.deletionId).first<{orderId: string; state: string}>();
      return deletion?.state === "completed" ? result(deletion.orderId, (writes[5]?.meta.changes ?? 0) > 0) : reject("deletion_waiting_for_uncertain_work");
    });
  }
}
