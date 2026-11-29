import { env } from "cloudflare:workers";
import { applyD1Migrations } from "cloudflare:test";
import { beforeAll, beforeEach, describe, expect, inject, it, vi } from "vitest";
import { OrderLedger } from "../../src/storage/order-ledger";
import { OperationsService } from "../../src/operations/service";
import type { OperationsOptions, OperationsPolicy, OperationsPorts } from "../../src/operations/types";
import type { MutationResult, OrderPolicy, RevisionRecord } from "../../src/domain/order-types";

const db = env.ORDER_DB;
const assets = env.PACKAGE_ASSETS;
const ledger = new OrderLedger(db);
const hash = "a".repeat(64);
const purchasePolicy: OrderPolicy = {
  version: "synthetic-operations", amountMinor: 999, currency: "USD", maxChildren: 4,
  productionWindowMs: 100, correctionWindowMs: 700, maxCorrections: 1,
  accessWindowMs: 9000, maxProductionCostMicros: 100, maxAttemptsPerAction: 2,
};
const operationsPolicy: OperationsPolicy = {
  passLeaseMs: 100_000, actionLeaseMs: 20, reconcileDelayMs: 1, notificationRetryMs: 10, maxNotificationAttempts: 2, maxRefundAttempts: 2, maxWorkflowRestarts: 2,
  reminderOffsetsMs: [100, 700], draftRetentionMs: 10_000, draftNoticeMs: 1000, accessExpiryNoticeMs: 1000, failedContentRetentionMs: 1000, objectPageSize: 2,
};
let now = 1000;
let ports: OperationsPorts;
let observations: {stage: string; outcome: string; count: number}[];
function options(policy: OperationsPolicy = operationsPolicy): OperationsOptions {
  return {db, assets, ledger, clock: () => now, policy, ports, observe: (value) => { observations.push(value); }};
}
function service(policy?: OperationsPolicy): OperationsService { return new OperationsService(options(policy)); }
function accepted<T>(result: MutationResult<T>): T {
  if (result.status === "rejected") throw new Error(result.reason);
  return result.value;
}
async function paid(id = "order-one", policy = purchasePolicy) {
  accepted(await ledger.reserveCheckout({orderId: id, buyerRef: `buyer:${id}`, attemptKey: `checkout:${id}`, returnNonceHash: hash, policy, now}));
  accepted(await ledger.attachCheckoutSession({attemptKey: `checkout:${id}`, sessionRef: `session:${id}`, now}));
  return accepted(await ledger.recordVerifiedPayment({provider: "fixture", eventId: `payment-event:${id}`, eventHash: hash,
    attemptKey: `checkout:${id}`, sessionRef: `session:${id}`, paymentRef: `payment:${id}`, amountMinor: policy.amountMinor,
    currency: policy.currency, paidAt: now, observedAt: now}));
}
async function draft(id = "order-one", policy = purchasePolicy) {
  await paid(id, policy);
  return accepted(await ledger.saveDraft({orderId: id, expectedVersion: 0, payload: {children: [{displayName: "CHILD_SENTINEL", letter: "PRIVATE_LETTER_SENTINEL"}]},
    authorityRef: "verified-fixture-parent", now}));
}
async function submitted(id = "order-one", policy = purchasePolicy): Promise<RevisionRecord> {
  await draft(id, policy);
  return accepted(await ledger.submitRevision({orderId: id, revisionId: `revision:${id}`, submissionKey: "submit-one", expectedDraftVersion: 1,
    purpose: "initial", recipeVersion: "synthetic-recipe", now}));
}
async function ready(revision: RevisionRecord) {
  for (const kind of ["letter_pdf", "certificate_pdf", "audio_mp3"] as const) {
    const key = `orders/${revision.orderId}/revisions/${revision.id}/${kind}`;
    await assets.put(key, "SYNTHETIC_ARTIFACT");
    accepted(await ledger.recordArtifact({revisionId: revision.id, childSlot: 0, kind, objectKey: key, sha256: hash, byteLength: 18,
      mimeType: kind === "audio_mp3" ? "audio/mpeg" : "application/pdf", verifiedAt: now, deletionGeneration: revision.deletionGeneration, now}));
  }
  return accepted(await ledger.publishRevision({revisionId: revision.id, manifestHash: hash, accessVerifiedAt: now, now}));
}
async function resetDatabase() {
  const tables = ["cost_category_attestations","cost_journal","operator_audit","notification_deliveries", "notification_suppressions", "retention_notices", "access_expiry_notices", "notification_preferences", "reminder_jobs",
    "operations_alerts", "report_snapshots", "operations_heartbeat", "maintenance_progress", "maintenance_leases", "workflow_restarts", "ledger_events", "deletion_intents",
    "refund_obligations", "artifact_manifests", "artifact_records", "provider_leases", "provider_attempts", "provider_limits", "outbox_actions",
    "revisions", "drafts", "event_inbox", "checkout_reservations", "orders", "admission_control"];
  await db.batch(tables.map((table) => db.prepare(`DELETE FROM ${table}`)));
  await ledger.configureAdmission({maxOpenOrders: 100, maxReservedCostMicros: 10_000, salesPaused: false}, now);
}
async function pass(limit = 25) { return service().runPass({owner: crypto.randomUUID(), limit}); }
async function count(sql: string): Promise<number> { return (await db.prepare(sql).first<{total: number}>())!.total; }

beforeAll(async () => { await applyD1Migrations(db, inject("migrations")); });
beforeEach(async () => {
  now = 1000; observations = [];
  await resetDatabase();
  let page = await assets.list();
  while (page.objects.length) { await assets.delete(page.objects.map((object) => object.key)); page = await assets.list(); }
  ports = {
    dispatch: vi.fn(async () => {}), inspectWorkflow: vi.fn(async () => "running" as const), restartWorkflowAfterReconciliation: vi.fn(async () => {}),
    reconcileProviderAttempt: vi.fn(async () => ({state: "unknown" as const})),
    reconcileRefund: vi.fn(async () => ({state: "clear" as const, creditedMinor: 0, disputeOpen: false})),
    inspectExternalCredits: vi.fn(async () => ({state: "unknown" as const})),
    executeRefund: vi.fn(async (refund) => ({state: "succeeded" as const, providerRef: `refund-provider:${refund.orderId}`, creditedMinor: 999})),
    inspectCheckout: vi.fn(async () => ({state: "open" as const})),
    sendNotification: vi.fn(async ({actionKey}) => ({state: "accepted" as const, providerRef: `mail:${actionKey}`})),
    reconcileNotification: vi.fn(async () => ({state: "unknown" as const})), alert: vi.fn(async () => {}),
    revokeOrderAccess: vi.fn(async () => {}), invalidateRestoredAuthority: vi.fn(async () => {}),
    reconcileExternalMoneyBeforeRestore: vi.fn(async () => ({complete: true})), isTrafficFrozen: vi.fn(async () => false),
  };
});

describe("bounded independent reconciliation with real D1 and R2", () => {
  it("rejects missing policy and keeps concurrent/frozen passes from dispatching effects", async () => {
    expect(() => service({...operationsPolicy, actionLeaseMs: undefined} as unknown as OperationsPolicy)).toThrow();
    await db.prepare("INSERT INTO maintenance_leases VALUES ('operations','another-owner',2000,1000)").run();
    expect((await pass()).status).toBe("busy");
    expect(await service().heartbeat()).toBeNull();
    await db.prepare("DELETE FROM maintenance_leases").run();
    vi.mocked(ports.isTrafficFrozen).mockResolvedValue(true);
    expect((await pass()).status).toBe("frozen");
    expect(await service().heartbeat()).toEqual({startedAt: now, completedAt: now, outcome: "frozen"});
    expect(ports.dispatch).not.toHaveBeenCalled(); expect(ports.executeRefund).not.toHaveBeenCalled();
  });

  it("finds a lost job independently, permanently owes a missed deadline and leaves unfinished payments alone", async () => {
    const revision = await submitted(); await paid("unfinished"); now = revision.deadlineAt;
    await pass(); expect(await ledger.getRefund(revision.orderId)).toBeNull();
    now++; await pass();
    expect((await ledger.getRefund(revision.orderId))?.state).toBe("succeeded");
    expect((await ledger.getOrder(revision.orderId))?.stopBillableAt).toBe(now);
    expect(await ledger.getRefund("unfinished")).toBeNull();
    now += 10_000; await pass();
    expect(ports.executeRefund).toHaveBeenCalledTimes(1);
    expect((await ledger.getCheckoutByOrder("unfinished"))?.capacityReleasedAt).toBeNull();
    expect((await ledger.getCheckoutByOrder(revision.orderId))?.capacityReleasedAt).not.toBeNull();
  });

  it("never retries an unknown refund even beyond provider idempotency retention", async () => {
    const revision = await submitted(); now = revision.deadlineAt + 1;
    vi.mocked(ports.executeRefund).mockResolvedValue({state: "unknown"}); await pass();
    expect((await ledger.getRefund(revision.orderId))?.outcomeUnknown).toBe(true);
    now += 90_000_000; await pass();
    expect(ports.executeRefund).toHaveBeenCalledTimes(1);
    vi.mocked(ports.reconcileRefund).mockResolvedValue({state: "succeeded", providerRef: "external-refund-one", creditedMinor: 999});
    now++; await pass();
    expect((await ledger.getRefund(revision.orderId))?.state).toBe("succeeded");
    expect(ports.executeRefund).toHaveBeenCalledTimes(1);
  });

  it("reconciles an already completed external refund against an eligible restored ledger without creating another", async () => {
    const revision = await submitted(); now = revision.deadlineAt + 1;
    vi.mocked(ports.reconcileRefund).mockResolvedValue({state: "succeeded", providerRef: "refund-before-restore", creditedMinor: 999});
    await pass(); expect((await ledger.getRefund(revision.orderId))?.state).toBe("succeeded");
    expect(ports.executeRefund).not.toHaveBeenCalled();
  });

  it("keeps disputed or non-authoritative money inspections from authorizing a refund", async () => {
    const revision = await submitted(); now = revision.deadlineAt + 1;
    vi.mocked(ports.reconcileRefund).mockResolvedValue({state: "clear", creditedMinor: 0, disputeOpen: true});
    await pass(); expect((await ledger.getRefund(revision.orderId))?.state).toBe("eligible");
    now++; vi.mocked(ports.reconcileRefund).mockResolvedValue({state: "clear", creditedMinor: 1, disputeOpen: false});
    await pass(); expect(ports.executeRefund).not.toHaveBeenCalled();
  });

  it("bounds proven-not-credited refund failures while leaving the permanent obligation outstanding", async () => {
    const revision = await submitted(); now = revision.deadlineAt + 1;
    vi.mocked(ports.executeRefund).mockResolvedValue({state: "failed", creditedMinor: 0});
    for (let i = 0; i < 4; i++) { await pass(); now++; }
    expect(ports.executeRefund).toHaveBeenCalledTimes(2);
    expect((await ledger.getRefund(revision.orderId))?.state).toBe("failed");
    expect((await ledger.getOrder(revision.orderId))?.stopBillableAt).not.toBeNull();
    expect(ports.alert).toHaveBeenCalledWith(expect.objectContaining({code: "refund_failed"}));
  });

  it("uses durable cursors so a small page eventually handles every stalled order", async () => {
    for (const id of ["a", "b", "c", "d", "e"]) await submitted(id);
    now += 101;
    for (let i = 0; i < 3; i++) { await pass(2); now++; }
    expect(await count("SELECT COUNT(*) AS total FROM refund_obligations WHERE state='succeeded'")).toBe(5);
    expect(ports.executeRefund).toHaveBeenCalledTimes(5);
  });

  it("repairs missing dispatch only after instance lookup and preserves the revision identity", async () => {
    const revision = await submitted();
    accepted(await ledger.claimAction({actionKey: `fulfill:${revision.id}`, leaseToken: "lost-dispatch", now, leaseMs: 1}));
    now += 2; vi.mocked(ports.inspectWorkflow).mockResolvedValue("missing"); await pass();
    expect(ports.dispatch).toHaveBeenCalledWith(expect.objectContaining({id: revision.id, workflowId: revision.workflowId}));
    expect((await ledger.getAction(`fulfill:${revision.id}`))?.state).toBe("pending");
  });

  it("reconciles a stored provider receipt before restart while preserving an unknown actual cost upper bound", async () => {
    const revision = await submitted(); await ledger.configureProviderLimit("fixture-provider", 1);
    const attempt = accepted(await ledger.claimProviderAttempt({actionKey: "text-one", revisionId: revision.id, provider: "fixture-provider", estimatedCostMicros: 30,
      leaseToken: "provider-lease", leaseMs: 1, now}));
    now += 2; vi.mocked(ports.reconcileProviderAttempt).mockResolvedValue({state: "succeeded", outputRef: "orders/order-one/reconciled.json"});
    vi.mocked(ports.inspectWorkflow).mockResolvedValue("errored"); await pass();
    expect((await ledger.getProviderAttempt(attempt.id))?.actualCostMicros).toBeNull();
    expect(ports.restartWorkflowAfterReconciliation).toHaveBeenCalledTimes(1);
    expect(await count("SELECT COUNT(*) AS total FROM provider_leases")).toBe(0);
  });

  it("isolates a failing provider inspection from another order's refund obligation", async () => {
    const revision = await submitted("stalled"); await submitted("due"); await ledger.configureProviderLimit("fixture-provider", 1);
    accepted(await ledger.claimProviderAttempt({actionKey: "unknown-stage", revisionId: revision.id, provider: "fixture-provider", estimatedCostMicros: 5,
      leaseToken: "unknown-stage-lease", leaseMs: 1, now}));
    vi.mocked(ports.reconcileProviderAttempt).mockRejectedValue(new Error("PROVIDER_SECRET_SENTINEL"));
    now += 101; await pass();
    expect((await ledger.getRefund("due"))?.state).toBe("succeeded");
    expect(JSON.stringify(observations)).not.toContain("PROVIDER_SECRET_SENTINEL");
    expect(JSON.stringify(observations)).not.toContain("order-one");
  });

  it("restarts errored execution with no uncertain effects under a durable restart cap", async () => {
    const revision=await submitted(); vi.mocked(ports.inspectWorkflow).mockResolvedValue('errored');
    for (let i=0;i<4;i++) { await pass(); now++; }
    expect(ports.restartWorkflowAfterReconciliation).toHaveBeenCalledTimes(2);
    expect(await count("SELECT COUNT(*) AS total FROM ledger_events WHERE kind='workflow_restart'")).toBe(2);
    expect((await ledger.getRevision(revision.id))?.status).toBe('queued');
  });

  it("does not repeat an ambiguous native restart until instance state proves it ran", async () => {
    await submitted(); vi.mocked(ports.inspectWorkflow).mockResolvedValue('errored');
    vi.mocked(ports.restartWorkflowAfterReconciliation).mockRejectedValue(new Error('ambiguous restart'));
    await pass(); now+=21; await pass();
    expect(ports.restartWorkflowAfterReconciliation).toHaveBeenCalledTimes(1);
    vi.mocked(ports.inspectWorkflow).mockResolvedValue('running'); now++; await pass();
    vi.mocked(ports.inspectWorkflow).mockResolvedValue('errored');
    vi.mocked(ports.restartWorkflowAfterReconciliation).mockResolvedValue(); now++; await pass();
    expect(ports.restartWorkflowAfterReconciliation).toHaveBeenCalledTimes(2);
  });

  it("holds unreconciled provider effects instead of restarting an errored instance", async () => {
    const revision=await submitted(); await ledger.configureProviderLimit('fixture',1);
    accepted(await ledger.claimProviderAttempt({actionKey:'uncertain-stage',revisionId:revision.id,provider:'fixture',estimatedCostMicros:10,leaseToken:'uncertain-lease',leaseMs:1,now}));
    now+=2; vi.mocked(ports.inspectWorkflow).mockResolvedValue('errored'); await pass();
    expect(ports.restartWorkflowAfterReconciliation).not.toHaveBeenCalled();
    expect(await count("SELECT COUNT(*) AS total FROM provider_attempts WHERE status='unknown'")).toBe(1);
  });

  it("reconciles external credits before refund execution and keeps partial credits in review", async () => {
    await submitted('partial'); await submitted('full'); now+=101;
    for (const id of ['partial','full']) await db.prepare("INSERT INTO event_inbox VALUES ('stripe',?,?,?,'refund_hint','received',?,NULL)").bind(`refund-event:${id}`,hash,id,now).run();
    vi.mocked(ports.inspectExternalCredits).mockImplementation(async order=>({state:'verified',creditedMinor:order.id==='partial'?100:999,disputeState:'none'}));
    await pass();
    expect((await ledger.getOrder('partial'))).toMatchObject({creditState:'partial',financialReviewRequired:true});
    expect((await ledger.getOrder('full'))?.creditState).toBe('full');
    expect((await ledger.getCheckoutByOrder('full'))?.capacityReleasedAt).not.toBeNull();
    expect((await ledger.getRefund('partial'))?.reason).toBe('deadline_missed');
    expect(ports.executeRefund).not.toHaveBeenCalled();
    expect(await count("SELECT COUNT(*) AS total FROM event_inbox WHERE kind='refund_hint' AND outcome='applied'")).toBe(2);
    expect(ports.alert).toHaveBeenCalledWith(expect.objectContaining({code:'financial_review_required'}));
  });
});

describe("bounded neutral notifications", () => {
  it("sends at most two incomplete-checklist reminders and never starts an inactivity refund", async () => {
    await paid(); await paid('fully-credited');
    accepted(await ledger.recordVerifiedExternalCredit({orderId:'fully-credited',creditedMinor:999,disputeState:'none',evidenceRef:'completed-credit',now}));
    now += 100; await pass(); now += 600; await pass(); now += 10_000; await pass();
    expect(vi.mocked(ports.sendNotification).mock.calls.filter(([input]) => input.purpose === "reminder")).toHaveLength(2);
    expect(await ledger.getRefund("order-one")).toBeNull();
    expect((await ledger.getOrder("order-one"))?.personalizationState).toBe("not_started");
  });

  it("does not send a burst after a delayed scan and respects opt-out", async () => {
    await paid(); await paid("opted-out"); await service().setReminderOptOut("opted-out", true);
    now += 700; await pass();
    const reminders = vi.mocked(ports.sendNotification).mock.calls.filter(([input]) => input.purpose === "reminder");
    expect(reminders).toHaveLength(1); expect(reminders[0]![0].actionKey).toBe("reminder:2:order-one");
  });

  it("retains unknown sends at the retry cap and reconciles instead of sending again", async () => {
    await paid(); vi.mocked(ports.sendNotification).mockResolvedValue({state: "unknown"});
    const ops = service({...operationsPolicy, maxNotificationAttempts: 1});
    await ops.runPass({owner: "mail-pass-one"});
    now += 50; await ops.runPass({owner: "mail-pass-two"});
    expect(ports.sendNotification).toHaveBeenCalledTimes(1);
    expect((await ledger.getAction("access:order-one"))?.state).toBe("unknown");
    vi.mocked(ports.reconcileNotification!).mockResolvedValue({state: "accepted", providerRef: "accepted-despite-timeout"});
    now += operationsPolicy.notificationRetryMs; await ops.runPass({owner: "mail-pass-three"});
    expect((await ledger.getAction("access:order-one"))?.state).toBe("completed");
    expect(ports.sendNotification).toHaveBeenCalledTimes(1);
  });

  it("caps known notification retries and exposes critical delivery exceptions", async () => {
    await paid(); vi.mocked(ports.sendNotification).mockResolvedValue({state: "failed", retryable: true});
    await pass(); now += 10; await pass(); now += 20; await pass();
    expect(ports.sendNotification).toHaveBeenCalledTimes(2);
    expect((await ledger.getAction("access:order-one"))?.state).toBe("cancelled");
    expect(ports.alert).toHaveBeenCalledWith(expect.objectContaining({code: "notification_unavailable"}));
  });

  it("records signed delivery evidence idempotently and suppresses bounce loops until verified contact recovery", async () => {
    await paid(); await pass();
    const event = {provider: "fixture-email", eventId: "bounce-event", eventHash: hash, actionKey: "access:order-one", providerRef: "mail:access:order-one", state: "bounced" as const};
    expect(await service().recordVerifiedNotificationEvent(event)).toBe("applied");
    expect(await service().recordVerifiedNotificationEvent(event)).toBe("duplicate");
    expect(await service().recordVerifiedNotificationEvent({...event, eventHash: "b".repeat(64)})).toBe("rejected");
    now += 100; await pass();
    expect(vi.mocked(ports.sendNotification).mock.calls.filter(([input]) => input.purpose === "reminder")).toHaveLength(0);
    await service().clearNotificationSuppression("buyer:order-one", "verified-new-contact");
    now += 600; await pass();
    expect(vi.mocked(ports.sendNotification).mock.calls.filter(([input]) => input.purpose === "reminder")).toHaveLength(1);
  });
});

describe("retention, in-flight work and out-of-snapshot deletion intent", () => {
  it("warns before draft removal, preserves the paid entitlement and permits a fresh checklist", async () => {
    await draft(); now += 9000; await pass();
    expect(ports.sendNotification).toHaveBeenCalledWith(expect.objectContaining({purpose: "retention_notice"}));
    expect((await ledger.getDraft("order-one"))?.payload).not.toBeNull();
    now += 1000; await pass();
    expect((await ledger.getDraft("order-one"))?.payload).toBeNull();
    expect((await ledger.getOrder("order-one"))?.contentState).toBe("active");
    expect((await ledger.getOrder("order-one"))?.paymentState).toBe("paid");
    expect(await ledger.getRefund("order-one")).toBeNull();
    accepted(await ledger.saveDraft({orderId: "order-one", expectedVersion: 2, payload: {children: [{displayName: "New draft"}]}, authorityRef: "new-parent-confirmation", now}));
    expect((await ledger.getDraft("order-one"))?.version).toBe(3);
  });

  it("does not remove a newly saved draft under an old retention decision", async () => {
    await draft();
    accepted(await ledger.saveDraft({orderId: "order-one", expectedVersion: 1, payload: {children: [{displayName: "Fresh"}]}, authorityRef: "parent-confirmation", now: now + 1}));
    now += 2;
    expect(await service().requestDeletion({orderId: "order-one", scope: "draft", expectedDraftVersion: 1})).toEqual({status: "rejected"});
    expect((await assets.list({prefix: "deletion-intents/"})).objects).toHaveLength(0);
    expect((await ledger.getDraft("order-one"))?.payload?.children[0]?.displayName).toBe("Fresh");
  });

  it("fences claims immediately and waits for every uncertain object-producing attempt before declaring deletion complete", async () => {
    const revision = await submitted(); await ledger.configureProviderLimit("local-pdf", 1);
    const attempt = accepted(await ledger.claimProviderAttempt({actionKey: "pdf-one", revisionId: revision.id, provider: "local-pdf", estimatedCostMicros: 0,
      leaseToken: "pdf-lease", leaseMs: 20, now}));
    await assets.put(`orders/${revision.orderId}/revisions/${revision.id}/working/partial.pdf`, "private-partial");
    const request = await service().requestDeletion({orderId: revision.orderId, scope: "content"});
    expect(request.status).toBe("pending");
    expect((await service().processDeletion(request.deletionId!)).status).toBe("pending");
    expect(await assets.head(`orders/${revision.orderId}/revisions/${revision.id}/working/partial.pdf`)).not.toBeNull();
    expect((await ledger.getOrder(revision.orderId))?.contentState).toBe("deleting");
    expect((await ledger.claimProviderAttempt({actionKey: "pdf-two", revisionId: revision.id, provider: "local-pdf", estimatedCostMicros: 0,
      leaseToken: "pdf-two-lease", leaseMs: 20, now})).status).toBe("rejected");
    await assets.put(`orders/${revision.orderId}/late-output.pdf`, "late-private-content");
    accepted(await ledger.finishProviderAttempt({attemptId: attempt.id, leaseToken: "pdf-lease", status: "succeeded", outputRef: `orders/${revision.orderId}/late-output.pdf`, actualCostMicros: 0, now}));
    expect((await service().processDeletion(request.deletionId!)).status).toBe("completed");
    expect((await assets.list({prefix: `orders/${revision.orderId}/`})).objects).toHaveLength(0);
    expect((await ledger.getRevision(revision.id))?.payload).toBeNull();
    expect(ports.revokeOrderAccess).toHaveBeenCalled();
  });

  it("sweeps the whole expired order prefix in bounded pages, including unlisted working objects", async () => {
    const revision = await submitted(); await ready(revision);
    await assets.put(`orders/${revision.orderId}/revisions/${revision.id}/working/unlisted.json`, "private receipt");
    now += purchasePolicy.accessWindowMs;
    await pass(); expect((await ledger.getOrder(revision.orderId))?.contentState).toBe("deleting");
    now++; await pass(); expect((await ledger.getOrder(revision.orderId))?.contentState).toBe("deleted");
    expect((await assets.list({prefix: `orders/${revision.orderId}/`})).objects).toHaveLength(0);
    expect((await ledger.getCheckoutByOrder(revision.orderId))?.capacityReleasedAt).not.toBeNull();
  });

  it("sends one access-expiry warning using the original readiness anchor", async () => {
    const revision=await submitted(); await ready(revision);
    now+=purchasePolicy.accessWindowMs-operationsPolicy.accessExpiryNoticeMs;
    await pass(); now++; await pass();
    expect(vi.mocked(ports.sendNotification).mock.calls.filter(([input])=>input.purpose==='access_expiry')).toHaveLength(1);
    const notice=await db.prepare('SELECT expires_at AS expiresAt FROM access_expiry_notices WHERE order_id=?').bind(revision.orderId).first<{expiresAt:number}>();
    expect(notice?.expiresAt).toBe(1000+purchasePolicy.accessWindowMs);
    expect((await ledger.getOrder(revision.orderId))?.initialReadyAt).toBe(1000);
  });

  it("does not convert pre-deadline customer erasure into an automatic service refund", async () => {
    const revision=await submitted(); now=revision.deadlineAt-1;
    const request=await service().requestDeletion({orderId:revision.orderId,scope:'content'});
    now=revision.deadlineAt+1; await pass();
    expect((await ledger.getDeletion(request.deletionId!))?.state).toBe('completed');
    expect(await ledger.getRefund(revision.orderId)).toBeNull(); expect(ports.executeRefund).not.toHaveBeenCalled();
  });

  it("removes never-ready partial content even when money remains uncertain", async () => {
    const revision = await submitted();
    await assets.put(`orders/${revision.orderId}/working/partial`, "private-partial");
    now += 101; vi.mocked(ports.executeRefund).mockResolvedValue({state: "unknown"}); await pass();
    now += operationsPolicy.failedContentRetentionMs; await pass();
    expect((await ledger.getOrder(revision.orderId))?.contentState).toBe("deleted");
    expect((await ledger.getRefund(revision.orderId))?.outcomeUnknown).toBe(true);
    expect(ports.executeRefund).toHaveBeenCalledTimes(1);
  });

  it("replays external deletion intent after a D1 rollback, only after money checks and global authority invalidation", async () => {
    await draft(); const request = await service().requestDeletion({orderId: "order-one", scope: "content"});
    expect((await service().processDeletion(request.deletionId!)).status).toBe("completed");
    await resetDatabase(); await draft();
    await assets.put("orders/order-one/restored-private-object", "RESTORED_CHILD_DATA");
    expect((await service().restoreDeletedDataPass({restoreId: "restore-one"})).status).toBe("blocked");
    vi.mocked(ports.isTrafficFrozen).mockResolvedValue(true);
    vi.mocked(ports.reconcileExternalMoneyBeforeRestore).mockResolvedValue({complete: false});
    expect((await service().restoreDeletedDataPass({restoreId: "restore-one"})).status).toBe("blocked");
    expect(ports.invalidateRestoredAuthority).not.toHaveBeenCalled();
    vi.mocked(ports.reconcileExternalMoneyBeforeRestore).mockResolvedValue({complete: true});
    expect((await service().restoreDeletedDataPass({restoreId: "restore-one"})).status).toBe("complete");
    expect(ports.invalidateRestoredAuthority).toHaveBeenCalledTimes(1);
    expect((await ledger.getDraft("order-one"))?.payload).toBeNull();
    expect((await assets.list({prefix: "orders/order-one/"})).objects).toHaveLength(0);
    expect((await assets.list({prefix: "deletion-intents/"})).objects).toHaveLength(1);
    expect((await service().runPass({owner: "still-frozen"})).status).toBe("frozen");
  });

  it("refuses a corrupted external tombstone instead of asserting completed deletion", async () => {
    await draft(); const request = await service().requestDeletion({orderId: "order-one", scope: "content"});
    const deletion = await ledger.getDeletion(request.deletionId!);
    await assets.put(deletion!.externalManifestRef, "{\"unverified\":true}");
    expect((await service().processDeletion(request.deletionId!)).status).toBe("rejected");
    expect((await ledger.getOrder("order-one"))?.contentState).toBe("deleting");
  });

  it("preserves pre-deadline erasure time when replaying its tombstone into an older D1 snapshot", async () => {
    const revision=await submitted(); now=revision.deadlineAt-1;
    const requested=await service().requestDeletion({orderId:revision.orderId,scope:'content'});
    await service().processDeletion(requested.deletionId!);
    now=1000; await resetDatabase(); await submitted(); now=revision.deadlineAt+1000;
    vi.mocked(ports.isTrafficFrozen).mockResolvedValue(true);
    expect((await service().restoreDeletedDataPass({restoreId:'cancellation-restore'})).status).toBe('complete');
    expect((await ledger.getRevision(revision.id))?.terminalAt).toBe(revision.deadlineAt-1);
    expect((await ledger.ensureDeadlineRefund({orderId:revision.orderId,now})).status).toBe('rejected');
  });
});

describe("UTC reports from the ledger", () => {
  it("separates day flows, current obligations, known costs and conservative unknown costs without private content", async () => {
    const day = "2026-11-28"; const start = Date.parse(`${day}T00:00:00.000Z`);
    now = start - 1; await paid("previous-day"); now = start; const revision = await submitted();
    await paid("eur-order", {...purchasePolicy, currency: "EUR", amountMinor: 1500});
    await ledger.configureProviderLimit("fixture-provider", 1);
    const attempt = accepted(await ledger.claimProviderAttempt({actionKey: "text-one", revisionId: revision.id, provider: "fixture-provider", estimatedCostMicros: 20,
      leaseToken: "cost-lease", leaseMs: 10, now}));
    accepted(await ledger.finishProviderAttempt({attemptId: attempt.id, leaseToken: attempt.leaseToken, status: "succeeded", outputRef: "orders/order-one/text", now}));
    now += 1; await ready(revision);
    const report = await service().buildDailyReport(day);
    expect(report.payments).toEqual([{count: 1, collectedMinor: 1500, currency: "EUR"}, {count: 1, collectedMinor: 999, currency: "USD"}]);
    expect(report.costs).toMatchObject({knownCostMicros: 0, unpricedUpperBoundMicros: 20, unresolvedAttempts: 0});
    expect(report.funnel).toMatchObject({submitted: 1, ready: 1, late: 0, meanReadyMs: 1});
    expect(report.obligations.find((row) => row.currency === "USD")?.unfinishedPaid).toBe(1);
    expect(report.health).toMatchObject({deliveryChecksUnknown:0,deliveryChecksReviewRequired:0});
    for (const sentinel of ["CHILD_SENTINEL", "PRIVATE_LETTER_SENTINEL", "buyer:order-one", "payment:order-one", "order-one", hash]) expect(JSON.stringify(report)).not.toContain(sentinel);
    await expect(service().buildDailyReport("2026-02-30")).rejects.toThrow();
  });

  it("distinguishes pending from completed refunds and deduplicates concurrent unchanged report versions", async () => {
    const day = "2026-11-28"; now = Date.parse(`${day}T00:00:00.000Z`);
    const revision = await submitted(); now += 101;
    vi.mocked(ports.executeRefund).mockResolvedValue({state: "pending", providerRef: "pending-refund", creditedMinor: 0}); await pass();
    const results = await Promise.all([service().buildDailyReport(day), service().buildDailyReport(day)]);
    expect(results[0]).toEqual(results[1]);
    expect(await count("SELECT COUNT(*) AS total FROM report_snapshots")).toBe(1);
    expect(results[0]!.completedRefunds).toEqual([]);
    expect(results[0]!.refunds).toEqual([{state: "pending", count: 1, amountMinor: 999, currency: "USD"}]);
    accepted(await ledger.reconcileRefund({orderId: revision.orderId, providerRef: "pending-refund", state: "succeeded", creditedMinor: 999, now}));
    const updated = await service().buildDailyReport(day);
    expect(updated.completedRefunds).toEqual([{count: 1, amountMinor: 999, currency: "USD"}]);
    expect(updated.obligations[0]?.pendingRefundMinor).toBe(0);
    expect(await count("SELECT COUNT(*) AS total FROM report_snapshots")).toBe(2);
  });

  it("never treats absent cost evidence as zero and invalidates a category attestation when new costs arrive", async () => {
    const day='2026-11-28'; now=Date.parse(`${day}T00:00:00.000Z`);
    const absent=await service().buildDailyReport(day);
    expect(absent.recordedCosts.every(value=>value.state==='absent' && value.amountMinorUsd===null)).toBe(true);
    expect(absent.contribution).toMatchObject({status:'unavailable',cashContributionUsdMicros:null});
    const entry={entryId:'fee-one',dayUtc:day,category:'processor_fee' as const,amountMinorUsd:31,evidenceRef:'synthetic-fee-evidence',actorHash:hash,attestCategoryComplete:false};
    expect(await service().recordCostEntry(entry)).toEqual({status:'applied',entryId:'fee-one',categoryState:'unreconciled'});
    expect((await service().recordCostEntry(entry)).status).toBe('duplicate');
    expect(await count('SELECT COUNT(*) AS total FROM cost_journal')).toBe(1);
    expect(await count("SELECT COUNT(*) AS total FROM operator_audit WHERE action='cost_entry'")).toBe(2);
    expect(await service().recordCostEntry({...entry,amountMinorUsd:32})).toEqual({status:'rejected',reason:'cost_entry_conflict'});
    expect(await count("SELECT COUNT(*) AS total FROM operator_audit WHERE action='cost_entry'")).toBe(2);
    expect(await service().recordCostEntry({...entry,attestCategoryComplete:true})).toMatchObject({categoryState:'reconciled'});
    await service().recordCostEntry({...entry,entryId:'fee-two',amountMinorUsd:11,evidenceRef:'second-fee'});
    expect((await service().buildDailyReport(day)).recordedCosts.find(value=>value.category==='processor_fee')).toMatchObject({state:'unreconciled',amountMinorUsd:42,entryCount:2});
    await expect(db.prepare("UPDATE cost_journal SET amount_minor_usd=0 WHERE entry_id='fee-one'").run()).rejects.toThrow('immutable_cost_entry');
  });

  it("calculates only evidenced USD cash contribution after explicit complete-category attestations", async () => {
    const day='2026-11-28'; now=Date.parse(`${day}T00:00:00.000Z`);
    const revision=await submitted(); await ledger.configureProviderLimit('fixture',1);
    const attempt=accepted(await ledger.claimProviderAttempt({actionKey:'priced-text',revisionId:revision.id,provider:'fixture',estimatedCostMicros:10,leaseToken:'priced-lease',leaseMs:10,now}));
    accepted(await ledger.finishProviderAttempt({attemptId:attempt.id,leaseToken:attempt.leaseToken,status:'succeeded',outputRef:'orders/order-one/priced',actualCostMicros:8,now}));
    await ready(revision);
    for (const [category,amount] of [['processor_fee',31],['infrastructure',5],['acquisition',100],['other',0]] as const) {
      await service().recordCostEntry({entryId:`cost-${category}`,dayUtc:day,category,amountMinorUsd:amount,evidenceRef:`evidence-${category}`,actorHash:hash,attestCategoryComplete:true});
    }
    const report=await service().buildDailyReport(day);
    expect(report.recordedCosts.every(value=>value.state==='reconciled')).toBe(true);
    expect(report.contribution).toEqual({status:'available',cashContributionUsdMicros:8_629_992,reasons:[]});
    expect(report.limitations.join(' ')).toContain('not earned revenue or profit');
    expect(JSON.stringify(report)).not.toContain(hash);
  });

  it("rolls cost and completeness back if the atomic operator audit fails", async () => {
    const day='2026-11-28'; now=Date.parse(`${day}T00:00:00.000Z`);
    await db.prepare("CREATE TRIGGER reject_cost_audit BEFORE INSERT ON operator_audit WHEN NEW.action='cost_entry' BEGIN SELECT RAISE(ABORT,'audit_unavailable'); END").run();
    try {
      await expect(service().recordCostEntry({entryId:'blocked-entry',dayUtc:day,category:'other',amountMinorUsd:0,evidenceRef:'synthetic-evidence',actorHash:hash,attestCategoryComplete:true})).rejects.toThrow('audit_unavailable');
      expect(await count('SELECT COUNT(*) AS total FROM cost_journal')).toBe(0);
      expect(await count('SELECT COUNT(*) AS total FROM cost_category_attestations')).toBe(0);
    } finally { await db.prepare('DROP TRIGGER reject_cost_audit').run(); }
  });
});
