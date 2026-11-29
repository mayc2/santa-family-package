import { tracing } from "cloudflare:workers";
import { OperationsService } from "./service";
import type { OperationsPolicy, OperationsPorts, RefundResolution } from "./types";
import { OrderLedger } from "../storage/index";
import { loadRuntimeConfiguration } from "../runtime-config";
import { createContactStore } from "../worker-api/services";
import { createEmailProvider } from "../providers/resend";
import { createStripePaymentProvider, type StripePaymentProvider } from "../providers/stripe";
import type { RefundCommand } from "../providers/contracts";
import type { RefundRecord } from "../domain/order-types";
import { canonicalJson } from "../providers/shared";
import { sha256 } from "../worker-api/http";
import { dispatchFulfillment, dispatchPendingFulfillment } from "../fulfillment/dispatch";
import { reconcileStoredAttempt } from "../fulfillment/reconcile";
import { observeOperation } from "../observability/operations";
import { isTrafficFrozen } from "../runtime-control";
import { verifyDueDeliveries } from "./delivery";

export const SYNTHETIC_OPERATIONS_POLICY: OperationsPolicy = {
  passLeaseMs: 300_000, actionLeaseMs: 60_000, reconcileDelayMs: 30_000,
  notificationRetryMs: 60_000, maxNotificationAttempts: 3, maxRefundAttempts: 3, maxWorkflowRestarts: 3,
  reminderOffsetsMs: [86_400_000, 604_800_000], draftRetentionMs: 7_776_000_000,
  draftNoticeMs: 604_800_000, accessExpiryNoticeMs: 604_800_000,
  failedContentRetentionMs: 604_800_000, objectPageSize: 100,
};
export function trafficFrozen(env: AdultApiEnv): Promise<boolean> { return isTrafficFrozen(env, env.PACKAGE_ASSETS); }
type Json = Record<string, unknown>;
async function readJson(bucket: R2Bucket, key: string): Promise<Json | null> {
  const object = await bucket.get(key);
  if (!object || object.size > 24_000) return null;
  const parsed: unknown = JSON.parse(await object.text());
  return parsed !== null && typeof parsed === "object" && !Array.isArray(parsed) ? parsed as Json : null;
}
async function writeOnce(bucket: R2Bucket, key: string, value: Json): Promise<Json> {
  const body = canonicalJson(value);
  await bucket.put(key, body, { onlyIf: { etagDoesNotMatch: "*" }, sha256: await sha256(body),
    httpMetadata: { contentType: "application/json", cacheControl: "private, no-store" } });
  const stored = await readJson(bucket, key);
  if (!stored || canonicalJson(stored) !== body) throw new Error("fixture_effect_conflict");
  return stored;
}
function refundCommand(refund: RefundRecord): RefundCommand {
  if (refund.currency !== "USD") throw new Error("refund_currency_unconfigured");
  return { obligationId: refund.orderId, paymentReference: refund.paymentRef, amountMinor: refund.amountMinor, currency: "usd", idempotencyKey: refund.idempotencyKey };
}

export function createOperationsService(env: AdultApiEnv, now: () => number = Date.now): OperationsService {
  const config = loadRuntimeConfiguration(env);
  const ledger = new OrderLedger(env.ORDER_DB);
  const synthetic = config.mode === "synthetic";
  const policy = synthetic ? SYNTHETIC_OPERATIONS_POLICY : JSON.parse(String(Reflect.get(env, "OPERATIONS_POLICY") ?? "null")) as OperationsPolicy;
  if (!policy) throw new Error("operations_configuration_required");
  let payment: StripePaymentProvider | undefined;
  if (!synthetic) { try { payment = createStripePaymentProvider(env); } catch { /* Existing obligations stay visible while provider configuration is repaired. */ } }

  async function inspectRefund(refund: RefundRecord): Promise<RefundResolution> {
    if (synthetic) {
      const receipt = await readJson(env.PACKAGE_ASSETS, `provider-fixtures/refunds/${refund.orderId}.json`);
      if (!receipt) return { state: "clear", creditedMinor: 0, disputeOpen: false };
      if (receipt.version !== 1 || receipt.orderId !== refund.orderId || receipt.paymentRef !== refund.paymentRef
        || receipt.amountMinor !== refund.amountMinor || receipt.currency !== refund.currency || receipt.state !== "succeeded"
        || typeof receipt.providerRef !== "string") return { state: "unknown" };
      return { state: "succeeded", providerRef: receipt.providerRef, creditedMinor: refund.amountMinor };
    }
    if (!payment) return { state: "unknown" };
    const inspection = await payment.inspectRefundLedger(refundCommand(refund));
    if (inspection.status !== "verified") return { state: "unknown" };
    if (inspection.refund) return { state: inspection.refund.state, providerRef: inspection.refund.reference, creditedMinor: inspection.creditedMinor };
    if (inspection.pendingOtherRefund) return { state: "unknown" };
    return { state: "clear", creditedMinor: inspection.creditedMinor, disputeOpen: inspection.disputeOpen };
  }

  const ports: OperationsPorts = {
    async dispatch(revision) { await dispatchFulfillment(env, revision); },
    async inspectWorkflow(revision) {
      try {
        const result = await (await env.FULFILLMENT.get(revision.workflowId)).status();
        return result.status === "complete" ? "complete" : result.status === "errored" || result.status === "terminated" ? "errored"
          : ["paused", "waiting", "waitingForPause"].includes(result.status) ? "waiting" : result.status === "unknown" ? "unknown" : "running";
      } catch (error) {
        // This is the runtime's explicit, bounded error code, not an arbitrary
        // transport failure or a guessed absence from a missing trace.
        if (error instanceof Error && /^(?:WorkflowError: )?\(instance\.not_found\) Instance does not exist$/.test(error.message)) return "missing";
        return "unknown";
      }
    },
    async restartWorkflowAfterReconciliation(revision) { await (await env.FULFILLMENT.get(revision.workflowId)).restart(); },
    async reconcileProviderAttempt(attempt) {
      const evidence = await reconcileStoredAttempt(attempt, env.PACKAGE_ASSETS);
      return evidence.status === "unknown" ? { state: "unknown" } : { state: "succeeded", providerRef: evidence.providerRef,
        outputRef: evidence.outputRef, ...(evidence.actualCostMicros === undefined ? {} : { actualCostMicros: evidence.actualCostMicros }) };
    },
    reconcileRefund: inspectRefund,
    async inspectExternalCredits(order) {
      if (!order.paymentRef) return { state: "unknown" };
      if (synthetic) {
        const receipt = await readJson(env.PACKAGE_ASSETS, `provider-fixtures/refunds/${order.id}.json`);
        if (!receipt) return { state: "verified", creditedMinor: 0, disputeState: "none" };
        if (receipt.version !== 1 || receipt.orderId !== order.id || receipt.paymentRef !== order.paymentRef
          || receipt.currency !== order.currency || receipt.amountMinor !== order.amountMinor || receipt.state !== "succeeded") return { state: "unknown" };
        return { state: "verified", creditedMinor: order.amountMinor, disputeState: "none" };
      }
      if (!payment || order.currency !== "USD") return { state: "unknown" };
      const inspected = await payment.inspectRefundLedger({ obligationId: order.id, paymentReference: order.paymentRef,
        amountMinor: order.amountMinor, currency: "usd", idempotencyKey: `refund:${order.id}` });
      if (inspected.status !== "verified" || inspected.pendingOtherRefund || inspected.paymentAmountMinor !== order.amountMinor) return { state: "unknown" };
      const disputes = await payment.inspectDisputes(order.paymentRef);
      if (disputes.status !== "verified" || (inspected.disputeOpen && disputes.state === "none")) return { state: "unknown" };
      return { state: "verified", creditedMinor: inspected.creditedMinor, disputeState: disputes.state };
    },
    async executeRefund(refund) {
      if (synthetic) {
        const order = await ledger.getOrder(refund.orderId);
        const paid = await readJson(env.PACKAGE_ASSETS, `provider-fixtures/payments/${refund.orderId}.json`);
        if (!order || !paid || paid.paymentRef !== refund.paymentRef || paid.amountMinor !== refund.amountMinor
          || order.disputeState === "open" || order.disputeState === "lost") return { state: "unknown" };
        await writeOnce(env.PACKAGE_ASSETS, `provider-fixtures/refunds/${refund.orderId}.json`, {
          version: 1, orderId: refund.orderId, paymentRef: refund.paymentRef, amountMinor: refund.amountMinor,
          currency: refund.currency, state: "succeeded", providerRef: `fixture-refund-${await sha256(refund.orderId)}`,
        });
        const result = await inspectRefund(refund);
        return result.state === "clear" ? { state: "unknown" } : result;
      }
      if (!payment) return { state: "unknown" };
      const result = await payment.refund(refundCommand(refund));
      if (result.status !== "accepted") return { state: "unknown" };
      // Re-read aggregate credits rather than treating accepted as completed money movement.
      const inspected = await inspectRefund(refund);
      return inspected.state === "clear" ? { state: "unknown" } : inspected;
    },
    async inspectCheckout(checkout) {
      if (synthetic) {
        const receipt = await readJson(env.PACKAGE_ASSETS, `provider-fixtures/payments/${checkout.orderId}.json`);
        if (!receipt) return { state: "open" };
        if (receipt.version !== 1 || receipt.orderId !== checkout.orderId || receipt.attemptKey !== checkout.attemptKey
          || receipt.sessionRef !== checkout.sessionRef || typeof receipt.sessionRef !== "string" || typeof receipt.paymentRef !== "string"
          || !Number.isSafeInteger(receipt.amountMinor) || !Number.isSafeInteger(receipt.paidAt)
          || typeof receipt.currency !== "string" || typeof receipt.eventId !== "string" || typeof receipt.eventHash !== "string") return { state: "unknown" };
        return { state: "paid", provider: "fixture", eventId: receipt.eventId, eventHash: receipt.eventHash, sessionRef: receipt.sessionRef,
          paymentRef: receipt.paymentRef, amountMinor: Number(receipt.amountMinor), currency: receipt.currency, paidAt: Number(receipt.paidAt) };
      }
      if (!payment || !checkout.sessionRef) return { state: "unknown" };
      const result = await payment.getCheckout(checkout.sessionRef);
      if (result.status !== "accepted" || result.value.attemptId !== checkout.attemptKey) return { state: "unknown" };
      if (result.value.state === "expired") return { state: "expired", sessionRef: result.value.reference };
      if (result.value.state === "open") return { state: "open" };
      if (!result.value.paymentReference) return { state: "unknown" };
      return { state: "paid", provider: "stripe", eventId: `reconcile:${result.value.reference}`,
        eventHash: await sha256(canonicalJson(result.value)), sessionRef: result.value.reference,
        paymentRef: result.value.paymentReference, amountMinor: result.value.amountMinor, currency: "USD", paidAt: now() };
    },
    async sendNotification(input) {
      if (synthetic) {
        const providerRef = `fixture-mail-${await sha256(input.actionKey)}`;
        await writeOnce(env.PACKAGE_ASSETS, `provider-fixtures/notifications/${await sha256(input.actionKey)}.json`, {
          version: 1, actionKey: input.actionKey, purpose: input.purpose, providerRef, state: "accepted",
        });
        return { state: "accepted", providerRef };
      }
      const email = createEmailProvider(env, async buyerRef => (await createContactStore(env).get(buyerRef))?.email ?? null);
      const result = await email.send({ idempotencyKey: input.actionKey, recipientId: input.buyerRef, purpose: input.purpose });
      return result.status === "accepted" ? { state: "accepted", providerRef: result.reference }
        : result.status === "failed" ? { state: "failed", retryable: result.retryable }
          : { state: "unknown", ...(result.reference ? { providerRef: result.reference } : {}) };
    },
    async reconcileNotification({ action }) {
      if (!synthetic) return { state: "unknown" };
      const receipt = await readJson(env.PACKAGE_ASSETS, `provider-fixtures/notifications/${await sha256(action.actionKey)}.json`);
      return receipt?.actionKey === action.actionKey && typeof receipt.providerRef === "string" ? { state: "accepted", providerRef: receipt.providerRef } : { state: "unknown" };
    },
    async revokeOrderAccess(orderId) {
      await env.ORDER_DB.batch([
        env.ORDER_DB.prepare("UPDATE identity_capabilities SET revoked_at = ?, capability_epoch = capability_epoch + 1 WHERE order_id = ? AND revoked_at IS NULL").bind(now(), orderId),
        env.ORDER_DB.prepare("UPDATE identity_sessions SET revoked_at = ? WHERE order_id = ? AND revoked_at IS NULL").bind(now(), orderId),
      ]);
    },
    async invalidateRestoredAuthority() {
      await env.ORDER_DB.batch([
        env.ORDER_DB.prepare("UPDATE identity_principals SET auth_epoch = auth_epoch + 1"),
        env.ORDER_DB.prepare("DELETE FROM identity_sessions"), env.ORDER_DB.prepare("DELETE FROM identity_capabilities"),
        env.ORDER_DB.prepare("DELETE FROM identity_otp_challenges"),
      ]);
    },
    async reconcileExternalMoneyBeforeRestore() {
      // Provider-wide orphan-payment discovery and a verified recovery cutoff are
      // required before traffic can reopen. A restored DB cannot prove completeness.
      return { complete: false };
    },
    async isTrafficFrozen() { return trafficFrozen(env); },
  };
  return new OperationsService({ db: env.ORDER_DB, assets: env.PACKAGE_ASSETS, ledger, clock: now, policy, ports,
    observe(event) { console.log(JSON.stringify({ event: "maintenance.stage", ...event })); },
  });
}

export async function runScheduledOperations(env: AdultApiEnv, scheduledTime: number): Promise<void> {
  await observeOperation({ operation: "report.aggregate", stage: "report", tracing }, async () => {
    if (!await trafficFrozen(env)) {
      try { await dispatchPendingFulfillment(env); } catch { /* The independent financial deadline scan must still run. */ }
    }
    const service = createOperationsService(env);
    const pass = await service.runPass({ owner: crypto.randomUUID(), limit: 25 });
    if (!await trafficFrozen(env)) await verifyDueDeliveries(env);
    const scheduled = new Date(scheduledTime);
    if (scheduled.getUTCHours() === 0 && scheduled.getUTCMinutes() === 5) {
      await service.buildDailyReport(new Date(scheduledTime - 86_400_000).toISOString().slice(0, 10));
    }
    // Preserve the last completed pass while the next pass is running. A failed,
    // frozen or skipped pass cannot refresh the independent monitor's heartbeat.
    if (pass.status === "complete") await env.ORDER_DB.prepare(`INSERT INTO maintenance_monitor VALUES (1,?)
      ON CONFLICT(id) DO UPDATE SET last_completed_at=excluded.last_completed_at`).bind(Date.now()).run();
  });
}
