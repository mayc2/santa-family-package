import { digest, requireDigest, requireReference, requireSafeInteger } from "../domain/order-policy";
import type { ActionRecord, RevisionRecord } from "../domain/order-types";
import { RetentionService } from "./retention";
import { buildDailyReport } from "./reports";
import { recordCostEntry } from "./costs";
import type { CostEntryInput, CostEntryResult, DailyReport, NotificationPurpose, NotificationResolution, OperationsAlertCode, OperationsOptions, OperationsStage, PassResult, RefundResolution } from "./types";

type CursorRow = {cursorKey: string};
const PURPOSES: Partial<Record<ActionRecord["kind"], NotificationPurpose>> = {
  notify_access: "access", notify_ready: "ready", notify_refund: "refund", notify_reminder: "reminder", notify_retention: "retention_notice", notify_expiry: "access_expiry",
};

/** Independent bounded supervisor. Provider and Workflow effects are injected capabilities. */
export class OperationsService {
  private readonly retention: RetentionService;
  constructor(private readonly options: OperationsOptions) {
    for (const name of ["passLeaseMs", "actionLeaseMs", "reconcileDelayMs", "notificationRetryMs", "maxNotificationAttempts", "maxRefundAttempts", "maxWorkflowRestarts",
      "draftRetentionMs", "draftNoticeMs", "accessExpiryNoticeMs", "failedContentRetentionMs", "objectPageSize"] as const) requireSafeInteger(options.policy[name], name, 1);
    if (!Array.isArray(options.policy.reminderOffsetsMs) || options.policy.reminderOffsetsMs.length !== 2) throw new Error("Invalid reminder policy");
    for (const offset of options.policy.reminderOffsetsMs) requireSafeInteger(offset, "reminder offset", 1);
    if (options.policy.objectPageSize > 100 || options.policy.maxNotificationAttempts > 20 || options.policy.maxRefundAttempts > 20 || options.policy.maxWorkflowRestarts>20
      || options.policy.draftNoticeMs >= options.policy.draftRetentionMs
      || options.policy.reminderOffsetsMs[0] <= 0 || options.policy.reminderOffsetsMs[1] <= options.policy.reminderOffsetsMs[0]) throw new Error("Invalid operations policy");
    this.retention = new RetentionService(options, (code) => this.alert(code));
  }
  private now(): number { const now = this.options.clock(); requireSafeInteger(now, "server timestamp"); return now; }
  private emit(stage: OperationsStage, outcome: "complete" | "pending" | "failed", count: number): void {
    try { this.options.observe?.({stage, outcome, count}); } catch { /* Monitoring cannot change durable outcomes. */ }
  }
  private async alert(code: OperationsAlertCode): Promise<void> {
    const now = this.now();
    const record = await this.options.db.prepare(`INSERT INTO operations_alerts VALUES (?, 1, ?, ?)
      ON CONFLICT(code) DO UPDATE SET occurrences = occurrences + 1, last_seen_at = excluded.last_seen_at RETURNING occurrences`)
      .bind(code, now, now).first<{occurrences: number}>();
    try { await this.options.ports.alert?.({code, count: record?.occurrences ?? 1}); } catch { /* Durable alert remains available. */ }
  }
  private async assertLease(owner: string): Promise<void> {
    const lease = await this.options.db.prepare("SELECT 1 AS held FROM maintenance_leases WHERE job = 'operations' AND owner = ? AND lease_until > ?")
      .bind(owner, this.now()).first<{held: number}>();
    if (!lease) throw new Error("maintenance_lease_lost");
  }
  private async scan<T extends CursorRow>(job: string, sql: string, limit: number, work: (row: T) => Promise<void>, owner: string): Promise<number> {
    const progress = await this.options.db.prepare("SELECT cursor, next_run_at AS nextRunAt FROM maintenance_progress WHERE job = ?").bind(job)
      .first<{cursor: string; nextRunAt: number}>();
    const now = this.now();
    if (progress && progress.nextRunAt > now) return 0;
    const rows = (await this.options.db.prepare(sql).bind(progress?.cursor ?? "", limit).all<T>()).results;
    let cursor = progress?.cursor ?? "";
    for (const row of rows) {
      await this.assertLease(owner);
      try { await work(row); }
      catch { await this.alert("reconciliation_unavailable"); }
      cursor = row.cursorKey;
      await this.options.db.prepare(`INSERT INTO maintenance_progress(job, cursor, next_run_at) VALUES (?, ?, 0)
        ON CONFLICT(job) DO UPDATE SET cursor = excluded.cursor`).bind(job, cursor).run();
    }
    await this.options.db.prepare(`INSERT INTO maintenance_progress(job, cursor, next_run_at, completed_at) VALUES (?, ?, ?, ?)
      ON CONFLICT(job) DO UPDATE SET cursor = excluded.cursor, next_run_at = excluded.next_run_at, completed_at = excluded.completed_at`)
      .bind(job, rows.length < limit ? "" : cursor, now + this.options.policy.reconcileDelayMs, this.now()).run();
    return rows.length;
  }

  async runPass(input: {owner: string; limit?: number}): Promise<PassResult> {
    requireReference(input.owner, "maintenance owner"); const limit = input.limit ?? 25;
    requireSafeInteger(limit, "page size", 1); if (limit > 100) throw new Error("Page too large");
    const now = this.now(); const processed: Partial<Record<OperationsStage, number>> = {};
    const claimed = await this.options.db.prepare(`INSERT INTO maintenance_leases VALUES ('operations', ?, ?, ?)
      ON CONFLICT(job) DO UPDATE SET owner = excluded.owner, lease_until = excluded.lease_until, updated_at = excluded.updated_at
      WHERE maintenance_leases.lease_until <= ?`).bind(input.owner, now + this.options.policy.passLeaseMs, now, now).run();
    if (claimed.meta.changes !== 1) return {status: "busy", processed};
    await this.options.db.prepare(`INSERT INTO operations_heartbeat VALUES (1, ?, NULL, 'running')
      ON CONFLICT(id) DO UPDATE SET started_at = excluded.started_at, completed_at = NULL, outcome = 'running'`).bind(now).run();
    let status: PassResult["status"] = "complete";
    try {
      if (await this.options.ports.isTrafficFrozen()) status = "frozen";
      else {
        await this.options.ledger.markExpiredActionLeases(now, limit);
        await this.options.ledger.markExpiredProviderLeases(now, limit);
        await this.options.ledger.markExpiredRefundLeases(now, limit);
        processed.money = await this.reconcileExternalCredits(limit,input.owner);
        processed.deadline = await this.scan<{cursorKey: string}>("deadline", `SELECT DISTINCT o.id AS cursorKey FROM orders o JOIN revisions r ON r.order_id = o.id
          WHERE o.id > ? AND o.payment_ref IS NOT NULL AND o.credited_minor < o.amount_minor
          AND o.financial_review_required=0
          AND (r.status <> 'cancelled' OR r.terminal_at >= r.deadline_at)
          AND (r.ready_at IS NULL OR r.ready_at > r.deadline_at) AND NOT EXISTS (SELECT 1 FROM refund_obligations WHERE order_id = o.id)
          ORDER BY o.id LIMIT ?`, limit, async (row) => { await this.options.ledger.ensureDeadlineRefund({orderId: row.cursorKey, now: this.now()}); }, input.owner);
        processed.provider = await this.reconcileProviders(limit, input.owner);
        processed.refund = await this.reconcileRefunds(limit, input.owner);
        processed.checkout = await this.reconcileCheckouts(limit, input.owner);
        processed.dispatch = await this.reconcileDispatch(limit, input.owner);
        await this.scheduleReminders(limit, input.owner);
        processed.retention = await this.retention.scheduleDue(limit, () => this.assertLease(input.owner));
        processed.notification = await this.deliverNotifications(limit, input.owner);
        processed.retention += await this.scan<{cursorKey: string}>("deletion", "SELECT id AS cursorKey FROM deletion_intents WHERE state='pending' AND id>? ORDER BY id LIMIT ?", limit,
          async (row) => { await this.retention.processDeletion(row.cursorKey); }, input.owner);
        for (const [stage, count] of Object.entries(processed)) this.emit(stage as OperationsStage, "complete", count);
      }
    } catch {
      status = "failed";
      await this.alert("reconciliation_unavailable");
    } finally {
      await this.options.db.prepare("UPDATE operations_heartbeat SET completed_at = ?, outcome = ? WHERE id = 1 AND started_at = ?")
        .bind(this.now(), status, now).run();
      await this.options.db.prepare("DELETE FROM maintenance_leases WHERE job = 'operations' AND owner = ?").bind(input.owner).run();
    }
    return {status, processed};
  }

  private async reconcileProviders(limit: number, owner: string): Promise<number> {
    return this.scan<{cursorKey: string}>("provider", "SELECT id AS cursorKey FROM provider_attempts WHERE status = 'unknown' AND id > ? ORDER BY id LIMIT ?", limit, async (row) => {
      const attempt = await this.options.ledger.getProviderAttempt(row.cursorKey); if (!attempt || attempt.status !== "unknown") return;
      let resolution;
      try { resolution = await this.options.ports.reconcileProviderAttempt(attempt); } catch { resolution = {state: "unknown" as const}; }
      if (resolution.state === "unknown") return;
      const applied = await this.options.ledger.reconcileProviderAttempt({attemptId: attempt.id, status: resolution.state,
        ...(resolution.providerRef ? {providerRef: resolution.providerRef} : {}), ...(resolution.outputRef ? {outputRef: resolution.outputRef} : {}),
        ...(resolution.actualCostMicros !== undefined ? {actualCostMicros: resolution.actualCostMicros} : {}), now: this.now()});
      if (applied.status === "rejected") return;
      const revision = await this.options.ledger.getRevision(attempt.revisionId);
      const order = revision ? await this.options.ledger.getOrder(revision.orderId) : null;
      if (!revision || !order || order.stopBillableAt !== null || order.contentState !== "active" || revision.deadlineAt <= this.now()) return;
      const unresolved = await this.options.db.prepare("SELECT COUNT(*) AS total FROM provider_attempts WHERE revision_id = ? AND status IN ('unknown', 'in_flight')")
        .bind(revision.id).first<{total: number}>();
      if (unresolved?.total !== 0) return;
      const state = await this.options.ports.inspectWorkflow(revision);
      if (state === "errored") await this.restartWorkflow(revision,owner);
      else if (state === "missing") await this.options.ports.dispatch(revision);
    }, owner);
  }

  private async reconcileExternalCredits(limit: number, owner: string): Promise<number> {
    return this.scan<{cursorKey: string; provider: string; eventId: string; eventHash: string; orderId: string}>("external-money", `SELECT provider||char(31)||event_id AS cursorKey,
      provider,event_id AS eventId,event_hash AS eventHash,order_id AS orderId FROM event_inbox WHERE kind IN ('refund_hint','dispute_hint') AND outcome='received'
      AND provider||char(31)||event_id>? ORDER BY provider||char(31)||event_id LIMIT ?`,limit,async row => {
      const order=await this.options.ledger.getOrder(row.orderId); if (!order) return;
      let inspection;
      try { inspection=await this.options.ports.inspectExternalCredits(order); } catch { return; }
      if (inspection.state!=='verified') return;
      const applied=await this.options.ledger.recordVerifiedExternalCredit({orderId:order.id,creditedMinor:inspection.creditedMinor,disputeState:inspection.disputeState,
        evidenceRef:await digest(`${row.provider}:${row.eventId}:${row.eventHash}`),now:this.now()});
      if (applied.status==='rejected') { await this.alert('financial_review_required'); return; }
      await this.options.db.prepare("UPDATE event_inbox SET outcome='applied',processed_at=? WHERE provider=? AND event_id=? AND event_hash=? AND order_id=? AND kind IN ('refund_hint','dispute_hint')")
        .bind(this.now(),row.provider,row.eventId,row.eventHash,row.orderId).run();
      if (applied.value.creditState==='partial') await this.alert('financial_review_required');
    },owner);
  }

  private async applyRefundResolution(orderId: string, resolution: RefundResolution): Promise<boolean> {
    if (resolution.state === "unknown" || resolution.state === "clear") return false;
    const applied = await this.options.ledger.reconcileRefund({orderId, state: resolution.state, creditedMinor: resolution.creditedMinor,
      ...(resolution.providerRef ? {providerRef: resolution.providerRef} : {}), now: this.now()});
    if (applied.status === "rejected") { await this.alert("refund_uncertain"); return false; }
    await this.options.db.prepare("UPDATE outbox_actions SET state = ?, updated_at = ? WHERE action_key = ?")
      .bind(resolution.state === "failed" ? "failed" : "completed", this.now(), `refund:${orderId}`).run();
    if (resolution.state === "failed") await this.alert("refund_failed");
    if (resolution.state === "succeeded") await this.options.ledger.releaseSettledCapacity({orderId, now: this.now()});
    return true;
  }
  private async reconcileRefunds(limit: number, owner: string): Promise<number> {
    return this.scan<{cursorKey: string}>("refund", "SELECT order_id AS cursorKey FROM refund_obligations WHERE state <> 'succeeded' AND order_id > ? ORDER BY order_id LIMIT ?", limit, async (row) => {
      const refund = await this.options.ledger.getRefund(row.cursorKey); if (!refund || refund.state === "succeeded") return;
      let inspection: RefundResolution;
      try { inspection = await this.options.ports.reconcileRefund(refund); } catch { inspection = {state: "unknown"}; }
      if (await this.applyRefundResolution(refund.orderId, inspection)) return;
      if (inspection.state !== "clear" || inspection.disputeOpen || refund.outcomeUnknown || ["requested", "pending"].includes(refund.state)) {
        if (refund.outcomeUnknown) await this.alert("refund_uncertain");
        return;
      }
      const order = await this.options.ledger.getOrder(refund.orderId);
      if (!order || inspection.creditedMinor !== order.creditedMinor || order.financialReviewRequired || order.disputeState === "open" || order.disputeState === "lost") { await this.alert("refund_uncertain"); return; }
      if (refund.attempts >= this.options.policy.maxRefundAttempts) { await this.alert("refund_failed"); return; }
      await this.assertLease(owner);
      const claim = await this.options.ledger.claimRefund({orderId: refund.orderId, leaseToken: crypto.randomUUID(), leaseMs: this.options.policy.actionLeaseMs, now: this.now()});
      if (claim.status === "rejected") return;
      let outcome: RefundResolution;
      try { outcome = await this.options.ports.executeRefund(claim.value); } catch { outcome = {state: "unknown"}; }
      if (outcome.state === "unknown") {
        await this.options.ledger.reconcileRefund({orderId: refund.orderId, state: "unknown", creditedMinor: order.creditedMinor, now: this.now()});
        await this.alert("refund_uncertain");
      } else await this.applyRefundResolution(refund.orderId, outcome);
    }, owner);
  }

  private async reconcileCheckouts(limit: number, owner: string): Promise<number> {
    const checkouts = await this.scan<{cursorKey: string}>("checkout", "SELECT attempt_key AS cursorKey FROM checkout_reservations WHERE status IN ('reserved', 'payable') AND attempt_key > ? ORDER BY attempt_key LIMIT ?", limit, async (row) => {
      const checkout = await this.options.ledger.getCheckoutByAttempt(row.cursorKey); if (!checkout) return;
      let state;
      try { state = await this.options.ports.inspectCheckout(checkout); } catch { return; }
      if (state.state === "expired") await this.options.ledger.recordVerifiedCheckoutClosure({attemptKey: checkout.attemptKey, sessionRef: state.sessionRef, status: "expired", now: this.now()});
      else if (state.state === "paid") await this.options.ledger.recordVerifiedPayment({provider: state.provider, eventId: state.eventId, eventHash: state.eventHash,
        attemptKey: checkout.attemptKey, sessionRef: state.sessionRef, paymentRef: state.paymentRef, amountMinor: state.amountMinor, currency: state.currency,
        paidAt: state.paidAt, observedAt: this.now()});
    }, owner);
    const settled = await this.scan<{cursorKey: string}>("capacity", `SELECT o.id AS cursorKey FROM orders o JOIN checkout_reservations c ON c.order_id = o.id
      WHERE o.id > ? AND c.capacity_released_at IS NULL AND c.status = 'paid' AND (o.refund_state = 'succeeded' OR o.credited_minor=o.amount_minor OR o.initial_ready_at IS NOT NULL)
      ORDER BY o.id LIMIT ?`, limit, async (row) => { await this.options.ledger.releaseSettledCapacity({orderId: row.cursorKey, now: this.now()}); }, owner);
    return checkouts + settled;
  }

  private async reconcileDispatch(limit: number, owner: string): Promise<number> {
    return this.scan<{cursorKey: string}>("dispatch", "SELECT id AS cursorKey FROM revisions WHERE status IN ('queued', 'running') AND id > ? ORDER BY id LIMIT ?", limit, async (row) => {
      const revision = await this.options.ledger.getRevision(row.cursorKey);
      const order = revision ? await this.options.ledger.getOrder(revision.orderId) : null;
      if (!revision || !order || order.stopBillableAt !== null || order.contentState !== "active" || revision.deadlineAt <= this.now()) return;
      let state;
      try { state = await this.options.ports.inspectWorkflow(revision); } catch { state = "unknown"; }
      if (state === "missing") {
        const action = await this.options.ledger.getAction(`fulfill:${revision.id}`);
        if (action?.state === "unknown") await this.options.ledger.reconcileAction({actionKey: action.actionKey, outcome: "retry", now: this.now()});
        await this.options.ports.dispatch(revision);
      } else if (state === "errored") await this.restartWorkflow(revision,owner);
      else if (state === "complete" || state === "unknown") await this.alert("dispatch_stalled");
      if (state === 'running' || state === 'waiting' || state === 'complete') {
        await this.options.db.prepare("UPDATE workflow_restarts SET state='completed',updated_at=? WHERE revision_id=? AND state IN ('claimed','unknown')")
          .bind(this.now(),revision.id).run();
      }
    }, owner);
  }

  private async restartWorkflow(revision: RevisionRecord, owner: string): Promise<void> {
    await this.assertLease(owner);
    const now=this.now(); const token=crypto.randomUUID();
    await this.options.db.prepare("UPDATE workflow_restarts SET state='unknown',updated_at=? WHERE revision_id=? AND state='claimed' AND lease_until<?")
      .bind(now,revision.id,now).run();
    const writes=await this.options.db.batch([
      this.options.db.prepare(`INSERT INTO workflow_restarts(revision_id,attempts,state,lease_token,lease_until,updated_at)
        SELECT r.id,1,'claimed',?,?,? FROM revisions r JOIN orders o ON o.id=r.order_id WHERE r.id=? AND r.status IN ('queued','running')
        AND r.deadline_at>? AND o.payment_state='paid' AND o.refund_state='none' AND o.stop_billable_at IS NULL AND o.financial_review_required=0
        AND o.content_state='active' AND o.deletion_generation=r.deletion_generation
        AND NOT EXISTS (SELECT 1 FROM provider_attempts WHERE revision_id=r.id AND status IN ('unknown','in_flight'))
        ON CONFLICT(revision_id) DO UPDATE SET attempts=workflow_restarts.attempts+1,state='claimed',lease_token=excluded.lease_token,
          lease_until=excluded.lease_until,updated_at=excluded.updated_at WHERE workflow_restarts.state='completed'
          AND workflow_restarts.attempts<? AND workflow_restarts.updated_at+?<=?`)
        .bind(token,now+this.options.policy.actionLeaseMs,now,revision.id,now,this.options.policy.maxWorkflowRestarts,this.options.policy.reconcileDelayMs,now),
      this.options.db.prepare(`INSERT OR IGNORE INTO ledger_events SELECT 'workflow-restart:'||r.id||':'||w.attempts,r.order_id,r.id,'workflow_restart',?
        FROM workflow_restarts w JOIN revisions r ON r.id=w.revision_id WHERE w.revision_id=? AND w.state='claimed' AND w.lease_token=?`)
        .bind(now,revision.id,token),
    ]);
    if ((writes[0]?.meta.changes ?? 0)!==1) { await this.alert('dispatch_stalled'); return; }
    try {
      await this.options.ports.restartWorkflowAfterReconciliation(revision);
      await this.options.db.prepare("UPDATE workflow_restarts SET state='completed',updated_at=? WHERE revision_id=? AND state='claimed' AND lease_token=?")
        .bind(this.now(),revision.id,token).run();
    } catch {
      await this.options.db.prepare("UPDATE workflow_restarts SET state='unknown',updated_at=? WHERE revision_id=? AND state='claimed' AND lease_token=?")
        .bind(this.now(),revision.id,token).run();
      await this.alert('dispatch_stalled');
    }
  }

  async setReminderOptOut(orderId: string, optedOut: boolean): Promise<void> {
    await this.options.db.prepare(`INSERT INTO notification_preferences VALUES (?, ?, ?)
      ON CONFLICT(order_id) DO UPDATE SET reminders_opt_out = excluded.reminders_opt_out, updated_at = excluded.updated_at`)
      .bind(orderId, Number(optedOut), this.now()).run();
  }

  /** Caller verifies the provider signature and server-owned message correlation before this command. */
  async recordVerifiedNotificationEvent(input: {provider: string; eventId: string; eventHash: string; actionKey: string;
    providerRef: string; state: "delivered" | "bounced"}): Promise<"applied" | "duplicate" | "rejected"> {
    for (const value of [input.provider, input.eventId, input.actionKey, input.providerRef]) requireReference(value, "notification evidence");
    requireDigest(input.eventHash); const now = this.now();
    const writes = await this.options.db.batch([
      this.options.db.prepare(`INSERT OR IGNORE INTO event_inbox(provider,event_id,event_hash,order_id,kind,outcome,received_at)
        SELECT ?,?,?,order_id,'notification','received',? FROM notification_deliveries WHERE action_key=?
        AND (provider_ref IS NULL OR provider_ref=?)`).bind(input.provider,input.eventId,input.eventHash,now,input.actionKey,input.providerRef),
      this.options.db.prepare(`UPDATE notification_deliveries SET state=?,provider_ref=COALESCE(provider_ref,?),updated_at=? WHERE action_key=?
        AND (provider_ref IS NULL OR provider_ref=?) AND state IN ('sending','accepted','unknown','delivered')
        AND EXISTS (SELECT 1 FROM event_inbox WHERE provider=? AND event_id=? AND event_hash=? AND order_id=notification_deliveries.order_id
          AND kind='notification' AND outcome='received')`).bind(input.state,input.providerRef,now,input.actionKey,input.providerRef,input.provider,input.eventId,input.eventHash),
      this.options.db.prepare(`INSERT OR IGNORE INTO notification_suppressions
        SELECT o.buyer_ref,?,? FROM notification_deliveries n JOIN orders o ON o.id=n.order_id WHERE n.action_key=? AND n.state='bounced'
        AND n.provider_ref=? AND EXISTS (SELECT 1 FROM event_inbox WHERE provider=? AND event_id=? AND event_hash=? AND outcome='received')`)
        .bind(`${input.provider}:${input.eventId}`,now,input.actionKey,input.providerRef,input.provider,input.eventId,input.eventHash),
      this.options.db.prepare(`UPDATE outbox_actions SET state='completed',updated_at=? WHERE action_key=?
        AND EXISTS (SELECT 1 FROM notification_deliveries WHERE action_key=? AND state IN ('delivered','bounced') AND provider_ref=?)`)
        .bind(now,input.actionKey,input.actionKey,input.providerRef),
      this.options.db.prepare(`UPDATE event_inbox SET outcome='applied',processed_at=? WHERE provider=? AND event_id=? AND event_hash=? AND kind='notification'
        AND EXISTS (SELECT 1 FROM notification_deliveries WHERE action_key=? AND order_id=event_inbox.order_id AND state=? AND provider_ref=?)`)
        .bind(now,input.provider,input.eventId,input.eventHash,input.actionKey,input.state,input.providerRef),
    ]);
    const event = await this.options.db.prepare("SELECT event_hash AS hash,outcome FROM event_inbox WHERE provider=? AND event_id=?")
      .bind(input.provider,input.eventId).first<{hash: string; outcome: string}>();
    if (event?.hash !== input.eventHash || event.outcome !== "applied") return "rejected";
    if ((writes[0]?.meta.changes ?? 0) > 0 && input.state === "bounced") await this.alert("notification_unavailable");
    return (writes[0]?.meta.changes ?? 0) > 0 ? "applied" : "duplicate";
  }

  /** Authenticated contact recovery must verify the replacement destination before clearing a suppression. */
  async clearNotificationSuppression(buyerRef: string, evidenceRef: string): Promise<void> {
    requireReference(buyerRef, "buyer reference"); requireReference(evidenceRef, "contact recovery evidence");
    await this.options.db.prepare("DELETE FROM notification_suppressions WHERE buyer_ref=?").bind(buyerRef).run();
  }
  private async scheduleReminders(limit: number, owner: string): Promise<void> {
    await this.scan<{cursorKey: string}>("reminder", "SELECT id AS cursorKey FROM orders WHERE payment_ref IS NOT NULL AND personalization_state <> 'submitted' AND refund_state = 'none' AND credited_minor=0 AND stop_billable_at IS NULL AND financial_review_required=0 AND id > ? ORDER BY id LIMIT ?", limit, async (row) => {
      const order = await this.options.ledger.getOrder(row.cursorKey); if (!order || order.paidAt === null) return;
      const now = this.now();
      for (const [index, offset] of this.options.policy.reminderOffsetsMs.entries()) {
        const sequence = index + 1;
        await this.options.db.prepare("INSERT OR IGNORE INTO reminder_jobs VALUES (?, ?, ?, 'pending')").bind(order.id, sequence, order.paidAt + offset).run();
      }
      const preference = await this.options.db.prepare("SELECT reminders_opt_out AS optedOut FROM notification_preferences WHERE order_id = ?").bind(order.id).first<{optedOut: number}>();
      if (preference?.optedOut) {
        await this.options.db.prepare("UPDATE reminder_jobs SET state = 'suppressed' WHERE order_id = ? AND state = 'pending'").bind(order.id).run(); return;
      }
      const jobs = (await this.options.db.prepare("SELECT sequence FROM reminder_jobs WHERE order_id = ? AND state = 'pending' AND due_at <= ? ORDER BY sequence DESC").bind(order.id, now).all<{sequence: number}>()).results;
      const selected = jobs[0]; if (!selected) return;
      const actionKey = `reminder:${selected.sequence}:${order.id}`;
      await this.options.db.batch([
        this.options.db.prepare("UPDATE reminder_jobs SET state = 'suppressed' WHERE order_id = ? AND state = 'pending' AND sequence < ?").bind(order.id, selected.sequence),
        this.options.db.prepare(`INSERT OR IGNORE INTO outbox_actions(action_key,order_id,kind,available_at,created_at,updated_at)
          SELECT ?, id, 'notify_reminder', ?, ?, ? FROM orders WHERE id = ? AND personalization_state <> 'submitted' AND refund_state = 'none' AND credited_minor=0 AND stop_billable_at IS NULL AND financial_review_required=0`)
          .bind(actionKey, now, now, now, order.id),
        this.options.db.prepare("UPDATE reminder_jobs SET state = 'queued' WHERE order_id = ? AND sequence = ? AND EXISTS (SELECT 1 FROM outbox_actions WHERE action_key = ?)")
          .bind(order.id, selected.sequence, actionKey),
      ]);
    }, owner);
  }

  private async notificationPermitted(action: ActionRecord, purpose: NotificationPurpose): Promise<boolean> {
    const order = await this.options.ledger.getOrder(action.orderId); if (!order || order.paymentRef === null) return false;
    if (await this.options.db.prepare("SELECT 1 AS suppressed FROM notification_suppressions WHERE buyer_ref=?").bind(order.buyerRef).first()) return false;
    if (purpose === "reminder") {
      if (order.personalizationState === "submitted" || order.refundState !== "none" || order.creditedMinor>0 || order.stopBillableAt!==null || order.financialReviewRequired) return false;
      const preference = await this.options.db.prepare("SELECT reminders_opt_out AS optedOut FROM notification_preferences WHERE order_id = ?").bind(order.id).first<{optedOut: number}>();
      if (preference?.optedOut) return false;
      const sequence = Number(action.actionKey.split(":")[1]);
      const later = await this.options.db.prepare("SELECT 1 AS due FROM reminder_jobs WHERE order_id = ? AND sequence > ? AND due_at <= ?").bind(order.id, sequence, this.now()).first<{due: number}>();
      if (later) return false;
    }
    if (purpose === "ready" && (order.contentState !== "active" || order.initialReadyAt === null || this.now() >= order.initialReadyAt + order.policy.accessWindowMs)) return false;
    if (purpose === "access_expiry" && (order.contentState !== "active" || order.initialReadyAt === null || this.now() >= order.initialReadyAt + order.policy.accessWindowMs)) return false;
    if (purpose === "retention_notice") {
      const notice = await this.options.db.prepare("SELECT draft_version AS draftVersion FROM retention_notices WHERE order_id = ? AND action_key = ?").bind(order.id, action.actionKey).first<{draftVersion: number}>();
      const draft = await this.options.ledger.getDraft(order.id);
      if (!notice || draft?.version !== notice.draftVersion || !draft.payload || order.personalizationState === "submitted") return false;
    }
    return true;
  }

  private async settleNotification(action: ActionRecord, outcome: NotificationResolution): Promise<void> {
    const now = this.now(); const retry = outcome.state === "failed" && outcome.retryable && action.attempts < this.options.policy.maxNotificationAttempts;
    await this.options.db.batch([
      this.options.db.prepare(`UPDATE notification_deliveries SET state = ?, provider_ref = COALESCE(provider_ref, ?),
        accepted_at = CASE WHEN ? = 'accepted' THEN ? ELSE accepted_at END, updated_at = ? WHERE action_key = ?
        AND EXISTS (SELECT 1 FROM outbox_actions WHERE action_key = ? AND lease_token = ? AND state IN ('leased', 'unknown'))`)
        .bind(outcome.state, "providerRef" in outcome ? outcome.providerRef ?? null : null, outcome.state, now, now, action.actionKey, action.actionKey, action.leaseToken),
      this.options.db.prepare(`UPDATE outbox_actions SET state = ?, available_at = ?, updated_at = ?
        WHERE action_key = ? AND lease_token = ? AND state IN ('leased', 'unknown')`)
        .bind(outcome.state === "accepted" ? "completed" : outcome.state === "unknown" ? "unknown" : retry ? "failed" : "cancelled",
          now + this.options.policy.notificationRetryMs * Math.max(1, action.attempts), now, action.actionKey, action.leaseToken),
    ]);
    if (outcome.state === "failed" && !retry && ["notify_access", "notify_refund", "notify_retention"].includes(action.kind)) await this.alert("notification_unavailable");
  }
  private async deliverNotifications(limit: number, owner: string): Promise<number> {
    return this.scan<{cursorKey: string}>("notification", `SELECT action_key AS cursorKey FROM outbox_actions
      WHERE kind LIKE 'notify_%' AND state IN ('pending', 'failed', 'unknown') AND action_key > ? ORDER BY action_key LIMIT ?`, limit, async (row) => {
      const action = await this.options.ledger.getAction(row.cursorKey); if (!action || action.availableAt > this.now()) return;
      const purpose = PURPOSES[action.kind]; if (!purpose) return;
      await this.options.db.prepare("INSERT OR IGNORE INTO notification_deliveries(action_key,order_id,purpose,state,updated_at) VALUES (?, ?, ?, 'pending', ?)")
        .bind(action.actionKey, action.orderId, purpose, this.now()).run();
      if (action.state === "unknown") {
        if (!this.options.ports.reconcileNotification) return;
        const delivery = await this.options.db.prepare("SELECT provider_ref AS providerRef FROM notification_deliveries WHERE action_key = ?").bind(action.actionKey).first<{providerRef: string | null}>();
        try { await this.settleNotification(action, await this.options.ports.reconcileNotification({action, providerRef: delivery?.providerRef ?? null})); } catch { /* Unknown remains visible. */ }
        return;
      }
      if (!await this.notificationPermitted(action, purpose) || action.attempts >= this.options.policy.maxNotificationAttempts) {
        await this.options.db.batch([
          this.options.db.prepare("UPDATE notification_deliveries SET state = 'suppressed', updated_at = ? WHERE action_key = ?").bind(this.now(), action.actionKey),
          this.options.db.prepare("UPDATE outbox_actions SET state = 'cancelled', updated_at = ? WHERE action_key = ? AND state IN ('pending','failed','unknown')").bind(this.now(), action.actionKey),
        ]); return;
      }
      const claim = await this.options.ledger.claimAction({actionKey: action.actionKey, leaseToken: crypto.randomUUID(), now: this.now(), leaseMs: this.options.policy.actionLeaseMs});
      if (claim.status === "rejected") return;
      const order = await this.options.ledger.getOrder(action.orderId); if (!order) return;
      await this.options.db.prepare("UPDATE notification_deliveries SET state = 'sending', attempted_at = ?, updated_at = ? WHERE action_key = ?").bind(this.now(), this.now(), action.actionKey).run();
      let outcome: NotificationResolution;
      try { outcome = await this.options.ports.sendNotification({orderId: order.id, buyerRef: order.buyerRef, purpose, actionKey: action.actionKey}); }
      catch { outcome = {state: "unknown"}; }
      await this.settleNotification(claim.value, outcome);
    }, owner);
  }

  requestDeletion(input: {orderId: string; scope: "draft" | "content"; expectedDraftVersion?: number}) { return this.retention.requestDeletion(input); }
  processDeletion(deletionId: string) { return this.retention.processDeletion(deletionId); }
  restoreDeletedDataPass(input: {restoreId: string; cursor?: string; limit?: number}) { return this.retention.restoreDeletedDataPass(input); }
  async buildDailyReport(dayUtc: string): Promise<DailyReport> { return buildDailyReport(this.options, dayUtc); }
  async recordCostEntry(input:CostEntryInput):Promise<CostEntryResult> { return recordCostEntry(this.options,input); }
  async heartbeat(): Promise<{startedAt: number; completedAt: number | null; outcome: string} | null> {
    return this.options.db.prepare("SELECT started_at AS startedAt, completed_at AS completedAt, outcome FROM operations_heartbeat WHERE id = 1").first();
  }
}
