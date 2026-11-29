import { env } from "cloudflare:workers";
import { applyD1Migrations } from "cloudflare:test";
import { beforeAll, beforeEach, describe, expect, inject, it } from "vitest";
import { OrderLedger } from "../../src/storage/order-ledger";
import type { ArtifactKind, MutationResult, OrderPolicy, RevisionRecord } from "../../src/domain/order-types";

const db = env.ORDER_DB;
const ledger = new OrderLedger(db);
const policy: OrderPolicy = {
  version: "synthetic-v1", amountMinor: 999, currency: "USD", maxChildren: 4,
  productionWindowMs: 100, correctionWindowMs: 700, maxCorrections: 1,
  accessWindowMs: 9000, maxProductionCostMicros: 100, maxAttemptsPerAction: 2,
};
const hash = "a".repeat(64);
const now = 1000;

function accepted<T>(value: MutationResult<T>): T {
  expect(value.status).not.toBe("rejected");
  if (value.status === "rejected") throw new Error(value.reason);
  return value.value;
}
async function reserve(id = "order-one", buyerRef = "buyer-one") {
  return ledger.reserveCheckout({orderId: id, buyerRef, attemptKey: `attempt:${id}`, returnNonceHash: hash, policy, now});
}
async function paid(id = "order-one", buyerRef = "buyer-one") {
  accepted(await reserve(id, buyerRef));
  accepted(await ledger.attachCheckoutSession({attemptKey: `attempt:${id}`, sessionRef: `cs:${id}`, now: now + 1}));
  return accepted(await ledger.recordVerifiedPayment({provider: "fixture", eventId: `evt:${id}`, eventHash: hash,
    attemptKey: `attempt:${id}`, sessionRef: `cs:${id}`, paymentRef: `pi:${id}`, amountMinor: 999, currency: "USD", paidAt: now + 2, observedAt: now + 3}));
}
async function submitted(id = "order-one", childCount = 1): Promise<RevisionRecord> {
  await paid(id);
  accepted(await ledger.saveDraft({orderId: id, expectedVersion: 0, payload: {children: Array.from({length: childCount}, (_, i) => ({displayName: `Synthetic ${i}`}))}, authorityRef: "authority-fixture", now: now + 4}));
  return accepted(await ledger.submitRevision({orderId: id, revisionId: `revision:${id}`, submissionKey: "submit-one", expectedDraftVersion: 1,
    purpose: "initial", recipeVersion: "recipe-fixture", now: now + 5}));
}
async function artifacts(revision: RevisionRecord, verifiedAt: number) {
  for (let childSlot = 0; childSlot < revision.childCount; childSlot++) {
    for (const kind of ["letter_pdf", "certificate_pdf", "audio_mp3"] as const) {
      accepted(await ledger.recordArtifact({revisionId: revision.id, childSlot, kind, objectKey: `${revision.id}/${childSlot}/${kind}`,
        sha256: hash, byteLength: 20, mimeType: kind === "audio_mp3" ? "audio/mpeg" : "application/pdf",
        verifiedAt, deletionGeneration: revision.deletionGeneration, now: verifiedAt}));
    }
  }
}
async function count(table: string) {
  const allowed = new Set(["orders", "checkout_reservations", "revisions", "outbox_actions", "refund_obligations", "event_inbox", "provider_attempts", "provider_leases", "ledger_events"]);
  if (!allowed.has(table)) throw new Error("Invalid fixture table");
  return (await db.prepare(`SELECT COUNT(*) AS total FROM ${table}`).first<{total: number}>())!.total;
}

beforeAll(async () => { await applyD1Migrations(db, inject("migrations")); });
beforeEach(async () => {
  await db.batch([
    ...["ledger_events", "deletion_intents", "refund_obligations", "artifact_manifests", "artifact_records", "provider_leases", "provider_attempts",
      "provider_limits", "outbox_actions", "revisions", "drafts", "event_inbox", "checkout_reservations", "orders", "admission_control"]
      .map((table) => db.prepare(`DELETE FROM ${table}`)),
  ]);
  await ledger.configureAdmission({maxOpenOrders: 100, maxReservedCostMicros: 10_000, salesPaused: false}, now);
});

describe("real local D1 order ledger", () => {
  it("fails closed without admission settings and admits only one concurrent reservation at capacity", async () => {
    await db.prepare("DELETE FROM admission_control").run();
    expect((await reserve()).status).toBe("rejected");
    expect(await count("orders")).toBe(0);
    await ledger.configureAdmission({maxOpenOrders: 1, maxReservedCostMicros: 100, salesPaused: false}, now);
    const results = await Promise.all([reserve("first"), reserve("second")]);
    expect(results.filter((r) => r.status === "applied")).toHaveLength(1);
    expect(results.filter((r) => r.status === "rejected")).toHaveLength(1);
    expect(await count("orders")).toBe(1);
    expect(await count("checkout_reservations")).toBe(1);
  });

  it("counts payable and paid unfinished reservations until an authoritative resolution", async () => {
    await ledger.configureAdmission({maxOpenOrders: 1, maxReservedCostMicros: 100, salesPaused: false}, now);
    await paid();
    expect((await reserve("second")).status).toBe("rejected");
    expect((await ledger.recordVerifiedCheckoutClosure({attemptKey: "attempt:order-one", sessionRef: "cs:order-one", status: "expired", now: 5000})).status).toBe("rejected");
    expect((await ledger.ensureDeadlineRefund({orderId: "order-one", now: 1_000_000})).status).toBe("rejected");
    expect((await ledger.getOrder("order-one"))?.personalizationState).toBe("not_started");
  });

  it("releases an unpaid reservation only for its verified matching session", async () => {
    await ledger.configureAdmission({maxOpenOrders: 1, maxReservedCostMicros: 100, salesPaused: false}, now);
    accepted(await reserve());
    accepted(await ledger.attachCheckoutSession({attemptKey: "attempt:order-one", sessionRef: "cs:order-one", now: 1001}));
    expect((await ledger.recordVerifiedCheckoutClosure({attemptKey: "attempt:order-one", sessionRef: "wrong", status: "expired", now: 2000})).status).toBe("rejected");
    accepted(await ledger.recordVerifiedCheckoutClosure({attemptKey: "attempt:order-one", sessionRef: "cs:order-one", status: "expired", now: 2000}));
    expect((await reserve("second")).status).toBe("applied");
  });

  it("deduplicates payment events and rejects mismatched money or reused event identities", async () => {
    accepted(await reserve());
    const event = {provider: "fixture", eventId: "event-one", eventHash: hash, attemptKey: "attempt:order-one", sessionRef: "cs:order-one",
      paymentRef: "pi:order-one", amountMinor: 999, currency: "USD", paidAt: 1002, observedAt: 1003};
    expect((await ledger.recordVerifiedPayment({...event, eventId: "bad-money", amountMinor: 1})).status).toBe("rejected");
    const results = await Promise.all([ledger.recordVerifiedPayment(event), ledger.recordVerifiedPayment(event)]);
    expect(results.filter((r) => r.status === "applied")).toHaveLength(1);
    expect(results.filter((r) => r.status === "duplicate")).toHaveLength(1);
    expect((await ledger.recordVerifiedPayment({...event, eventHash: "b".repeat(64), paymentRef: "pi:other"})).status).toBe("rejected");
    expect((await ledger.getOrder("order-one"))?.paymentRef).toBe("pi:order-one");
    expect(await count("outbox_actions")).toBe(1);
  });

  it("binds a checkout return to the new order and one recoverable claim token", async () => {
    await paid("first", "buyer-one"); await paid("second", "buyer-two");
    const claim = {orderId: "second", nonceHash: hash, claimToken: "claim-two", now: 1010};
    expect(accepted(await ledger.claimCheckoutReturn(claim))).toBe("second");
    expect((await ledger.claimCheckoutReturn(claim)).status).toBe("duplicate");
    expect((await ledger.claimCheckoutReturn({...claim, claimToken: "other"})).status).toBe("rejected");
    expect((await ledger.claimCheckoutReturn({...claim, orderId: "first", nonceHash: "b".repeat(64)})).status).toBe("rejected");
    expect((await ledger.getOrder("second"))?.buyerRef).toBe("buyer-two");
  });

  it("guards competing draft edits and atomically submits one revision and one fulfillment action", async () => {
    await paid();
    const drafts = await Promise.all(["A", "B"].map((displayName) => ledger.saveDraft({orderId: "order-one", expectedVersion: 0,
      payload: {children: [{displayName}]}, authorityRef: "authority-fixture", now: 1004})));
    expect(drafts.filter((r) => r.status === "applied")).toHaveLength(1);
    expect(drafts.filter((r) => r.status === "rejected")).toHaveLength(1);
    const command = {orderId: "order-one", submissionKey: "submit-one", expectedDraftVersion: 1, purpose: "initial" as const, recipeVersion: "recipe-fixture", now: 1005};
    const submissions = await Promise.all(["revision-a", "revision-b"].map((revisionId) => ledger.submitRevision({...command, revisionId})));
    expect(submissions.filter((r) => r.status === "applied")).toHaveLength(1);
    expect(submissions.filter((r) => r.status === "rejected")).toHaveLength(1);
    const revision = accepted(submissions.find((r) => r.status === "applied")!);
    expect(revision.deadlineAt).toBe(1105);
    expect((await ledger.submitRevision({...command, revisionId: revision.id, now: 1040})).status).toBe("duplicate");
    expect(await count("revisions")).toBe(1);
    expect((await ledger.getAction(`fulfill:${revision.id}`))?.state).toBe("pending");
    expect(await count("outbox_actions")).toBe(2);
  });

  it("creates no outbox job for a stale rejected submission and preserves immutable timestamps in SQL", async () => {
    const revision = await submitted();
    const before = await count("outbox_actions");
    expect((await ledger.submitRevision({orderId: "order-one", revisionId: "stale", submissionKey: "another", expectedDraftVersion: 3,
      purpose: "initial", recipeVersion: "recipe-fixture", now: 1006})).status).toBe("rejected");
    expect(await count("outbox_actions")).toBe(before);
    await expect(db.prepare("UPDATE revisions SET deadline_at = deadline_at + 1 WHERE id = ?").bind(revision.id).run()).rejects.toThrow();
    await expect(db.prepare("UPDATE orders SET buyer_ref = 'another' WHERE id = 'order-one'").run()).rejects.toThrow();
    expect((await ledger.getRevision(revision.id))?.deadlineAt).toBe(1105);
  });

  it("rolls back the entire D1 batch when a later statement violates an immutable fact", async () => {
    await paid();
    await expect(db.batch([
      db.prepare("UPDATE orders SET fulfillment_state = 'failed' WHERE id = 'order-one'"),
      db.prepare("UPDATE orders SET amount_minor = 1 WHERE id = 'order-one'"),
    ])).rejects.toThrow();
    expect((await ledger.getOrder("order-one"))?.fulfillmentState).toBe("not_started");
  });

  it("repairs dispatch independently and makes stale action leases reconcile before retry", async () => {
    const revision = await submitted();
    expect((await ledger.listDueActions(1006)).some((a) => a.actionKey === `fulfill:${revision.id}`)).toBe(true);
    accepted(await ledger.claimAction({actionKey: `fulfill:${revision.id}`, leaseToken: "lease-one", now: 1006, leaseMs: 10}));
    expect(await ledger.markExpiredActionLeases(1017)).toBe(1);
    expect((await ledger.claimAction({actionKey: `fulfill:${revision.id}`, leaseToken: "lease-two", now: 1017, leaseMs: 10})).status).toBe("rejected");
    accepted(await ledger.reconcileAction({actionKey: `fulfill:${revision.id}`, outcome: "retry", now: 1018}));
    accepted(await ledger.claimAction({actionKey: `fulfill:${revision.id}`, leaseToken: "lease-two", now: 1018, leaseMs: 10}));
    expect((await ledger.completeAction({actionKey: `fulfill:${revision.id}`, leaseToken: "lease-one", now: 1019})).status).toBe("rejected");
    accepted(await ledger.completeAction({actionKey: `fulfill:${revision.id}`, leaseToken: "lease-two", now: 1019}));
  });

  it("enforces shared provider capacity, unknown outcomes and bounded cost across attempts", async () => {
    const first = await submitted("first"); const second = await submitted("second");
    await ledger.configureProviderLimit("fixture", 1);
    const command = {actionKey: "text:first", revisionId: first.id, provider: "fixture", estimatedCostMicros: 60, leaseToken: "provider-one", leaseMs: 10, now: 1006};
    const attempt = accepted(await ledger.claimProviderAttempt(command));
    expect((await ledger.claimProviderAttempt({...command, actionKey: "text:second", revisionId: second.id, leaseToken: "provider-two"})).status).toBe("rejected");
    expect(await ledger.markExpiredProviderLeases(1017)).toBe(1);
    expect((await ledger.claimProviderAttempt({...command, leaseToken: "provider-three", now: 1018})).status).toBe("rejected");
    expect(await count("provider_leases")).toBe(1);
    accepted(await ledger.reconcileProviderAttempt({attemptId: attempt.id, status: "failed", actualCostMicros: 50, now: 1019}));
    expect((await ledger.claimProviderAttempt({...command, leaseToken: "provider-four", now: 1020})).status).toBe("rejected");
    accepted(await ledger.claimProviderAttempt({...command, estimatedCostMicros: 40, leaseToken: "provider-four", now: 1020}));
    expect(await count("provider_attempts")).toBe(2);
  });

  it("deduplicates successful provider work using its durable output reference", async () => {
    const revision = await submitted(); await ledger.configureProviderLimit("fixture", 1);
    const command = {actionKey: "text:one", revisionId: revision.id, provider: "fixture", estimatedCostMicros: 20, leaseToken: "provider-one", leaseMs: 50, now: 1006};
    const attempt = accepted(await ledger.claimProviderAttempt(command));
    expect((await ledger.finishProviderAttempt({attemptId: attempt.id, leaseToken: "provider-one", status: "succeeded", now: 1007})).status).toBe("rejected");
    accepted(await ledger.finishProviderAttempt({attemptId: attempt.id, leaseToken: "provider-one", status: "succeeded", outputRef: "private/text.json", actualCostMicros: 10, now: 1007}));
    const repeat = await ledger.claimProviderAttempt({...command, leaseToken: "provider-two", now: 1008});
    expect(repeat.status).toBe("duplicate"); expect(accepted(repeat).outputRef).toBe("private/text.json");
    expect(await count("provider_attempts")).toBe(1); expect(await count("provider_leases")).toBe(0);
  });

  it("publishes only a complete matching four-child manifest and keeps readiness immutable", async () => {
    const revision = await submitted("order-one", 4);
    expect((await ledger.publishRevision({revisionId: revision.id, manifestHash: hash, accessVerifiedAt: 1010, now: 1010})).status).toBe("rejected");
    await artifacts(revision, 1010);
    const published = accepted(await ledger.publishRevision({revisionId: revision.id, manifestHash: hash, accessVerifiedAt: 1010, now: 1011}));
    expect(published.readyAt).toBe(1011);
    expect((await ledger.getOrder("order-one"))?.activeRevisionId).toBe(revision.id);
    expect((await ledger.publishRevision({revisionId: revision.id, manifestHash: hash, accessVerifiedAt: 1010, now: 1015})).status).toBe("duplicate");
    expect((await ledger.getRevision(revision.id))?.readyAt).toBe(1011);
    expect(await ledger.getRefund("order-one")).toBeNull();
  });

  it("keeps a missing audio asset incomplete and records one refund under competing checks", async () => {
    const revision = await submitted();
    for (const kind of ["letter_pdf", "certificate_pdf"] as ArtifactKind[]) accepted(await ledger.recordArtifact({revisionId: revision.id,
      childSlot: 0, kind, objectKey: kind, sha256: hash, byteLength: 1, mimeType: "application/pdf", verifiedAt: 1010, deletionGeneration: 0, now: 1010}));
    expect((await ledger.publishRevision({revisionId: revision.id, manifestHash: hash, accessVerifiedAt: 1010, now: 1011})).status).toBe("rejected");
    expect((await ledger.ensureDeadlineRefund({orderId: "order-one", now: 1105})).status).toBe("rejected");
    const results = await Promise.all([ledger.ensureDeadlineRefund({orderId: "order-one", now: 1106}), ledger.ensureDeadlineRefund({orderId: "order-one", now: 1106})]);
    expect(results.filter((r) => r.status === "applied")).toHaveLength(1);
    expect(await count("refund_obligations")).toBe(1);
    expect((await ledger.getOrder("order-one"))?.stopBillableAt).toBe(1106);
  });

  it("preserves refund eligibility after late in-flight completion and stops new paid work", async () => {
    const revision = await submitted(); await ledger.configureProviderLimit("fixture", 2);
    const attempt = accepted(await ledger.claimProviderAttempt({actionKey: "text:one", revisionId: revision.id, provider: "fixture", estimatedCostMicros: 10,
      leaseToken: "provider-one", leaseMs: 500, now: 1006}));
    accepted(await ledger.ensureDeadlineRefund({orderId: "order-one", now: 1106}));
    expect((await ledger.claimProviderAttempt({actionKey: "text:two", revisionId: revision.id, provider: "fixture", estimatedCostMicros: 10,
      leaseToken: "provider-two", leaseMs: 50, now: 1107})).status).toBe("rejected");
    accepted(await ledger.finishProviderAttempt({attemptId: attempt.id, leaseToken: "provider-one", status: "succeeded", outputRef: "private/late.json", actualCostMicros: 10, now: 1107}));
    await artifacts(revision, 1108);
    accepted(await ledger.publishRevision({revisionId: revision.id, manifestHash: hash, accessVerifiedAt: 1108, now: 1109}));
    expect((await ledger.getOrder("order-one"))?.refundState).toBe("eligible");
    expect((await ledger.getRefund("order-one"))?.amountMinor).toBe(999);
  });

  it("preserves the original complete package while a separate correction misses its own deadline", async () => {
    const revision = await submitted(); await artifacts(revision, 1010);
    accepted(await ledger.publishRevision({revisionId: revision.id, manifestHash: hash, accessVerifiedAt: 1010, now: 1011}));
    accepted(await ledger.saveDraft({orderId: "order-one", expectedVersion: 1, payload: {children: [{displayName: "Synthetic corrected"}]}, authorityRef: "authority-fixture", now: 1012}));
    const correction = accepted(await ledger.submitRevision({orderId: "order-one", revisionId: "correction-one", submissionKey: "correction-key", expectedDraftVersion: 2,
      purpose: "correction", recipeVersion: "recipe-fixture", now: 1013}));
    expect(correction.deadlineAt).toBe(1113);
    expect((await ledger.getOrder("order-one"))?.activeRevisionId).toBe(revision.id);
    accepted(await ledger.ensureDeadlineRefund({orderId: "order-one", now: 1114}));
    expect((await ledger.getRevision(revision.id))?.deadlineAt).toBe(1105);
    expect((await ledger.getOrder("order-one"))?.initialReadyAt).toBe(1011);
  });

  it("never repeats an uncertain refund after its lease or provider idempotency window expires", async () => {
    await submitted(); accepted(await ledger.ensureDeadlineRefund({orderId: "order-one", now: 1106}));
    const first = accepted(await ledger.claimRefund({orderId: "order-one", leaseToken: "refund-one", leaseMs: 10, now: 1107}));
    expect(await ledger.markExpiredRefundLeases(999999)).toBe(1);
    expect((await ledger.claimRefund({orderId: "order-one", leaseToken: "refund-two", leaseMs: 10, now: 999999})).status).toBe("rejected");
    const pending = accepted(await ledger.reconcileRefund({orderId: "order-one", providerRef: "re:one", state: "pending", creditedMinor: 0, now: 1000000}));
    expect(pending.state).toBe("pending"); expect((await ledger.getOrder("order-one"))?.creditedMinor).toBe(0);
    const refunded = accepted(await ledger.reconcileRefund({orderId: "order-one", providerRef: "re:one", state: "succeeded", creditedMinor: 999, now: 1000001}));
    expect(refunded.idempotencyKey).toBe(first.idempotencyKey);
    expect((await ledger.claimRefund({orderId: "order-one", leaseToken: "refund-three", leaseMs: 10, now: 1000002})).status).toBe("rejected");
    expect(await count("refund_obligations")).toBe(1);
    expect((await ledger.getOrder("order-one"))?.creditedMinor).toBe(999);
  });

  it("holds refunds during a dispute and rejects credit above the original payment", async () => {
    await submitted(); accepted(await ledger.ensureDeadlineRefund({orderId: "order-one", now: 1106}));
    accepted(await ledger.recordVerifiedDispute({orderId: "order-one", state: "open", creditedMinor: 0, now: 1107}));
    expect((await ledger.claimRefund({orderId: "order-one", leaseToken: "refund-one", leaseMs: 10, now: 1108})).status).toBe("rejected");
    accepted(await ledger.recordVerifiedDispute({orderId: "order-one", state: "won", creditedMinor: 0, now: 1109}));
    accepted(await ledger.claimRefund({orderId: "order-one", leaseToken: "refund-one", leaseMs: 10, now: 1110}));
    expect((await ledger.reconcileRefund({orderId: "order-one", providerRef: "re:one", state: "succeeded", creditedMinor: 1000, now: 1111})).status).toBe("rejected");
    expect((await ledger.getOrder("order-one"))?.creditedMinor).toBe(0);
  });

  it("fences late outputs during deletion and waits for uncertain work and a final object sweep", async () => {
    const revision = await submitted(); await ledger.configureProviderLimit("fixture", 1);
    const attempt = accepted(await ledger.claimProviderAttempt({actionKey: "text:one", revisionId: revision.id, provider: "fixture", estimatedCostMicros: 10,
      leaseToken: "provider-one", leaseMs: 10, now: 1006}));
    expect(accepted(await ledger.beginDeletion({orderId: "order-one", deletionId: "delete-one", scope: "content", externalManifestRef: "audit/deletion-one", now: 1007}))).toBe(1);
    expect((await ledger.recordArtifact({revisionId: revision.id, childSlot: 0, kind: "letter_pdf", objectKey: "private/late.pdf", sha256: hash, byteLength: 20,
      mimeType: "application/pdf", verifiedAt: 1008, deletionGeneration: 0, now: 1008})).status).toBe("rejected");
    expect((await ledger.completeDeletion({deletionId: "delete-one", objectsSwept: true, now: 1009})).status).toBe("rejected");
    await ledger.markExpiredProviderLeases(1017);
    accepted(await ledger.reconcileProviderAttempt({attemptId: attempt.id, status: "failed", actualCostMicros: 0, now: 1018}));
    expect((await ledger.completeDeletion({deletionId: "delete-one", objectsSwept: false, now: 1019})).status).toBe("rejected");
    accepted(await ledger.completeDeletion({deletionId: "delete-one", objectsSwept: true, now: 1020}));
    expect((await ledger.getRevision(revision.id))?.payload).toBeNull();
    expect((await ledger.getRevision(revision.id))?.status).toBe("cancelled");
    expect((await ledger.getOrder("order-one"))?.contentState).toBe("deleted");
    expect((await ledger.getOrder("order-one"))?.paymentState).toBe("paid");
  });

  it("deletes inactive draft content without expiring payment or accepting an old browser version", async () => {
    await paid();
    accepted(await ledger.saveDraft({orderId: "order-one", expectedVersion: 0, payload: {children: [{displayName: "Synthetic old"}]}, authorityRef: "authority-fixture", now: 1004}));
    accepted(await ledger.beginDeletion({orderId: "order-one", deletionId: "delete-draft", scope: "draft", externalManifestRef: "audit/draft", now: 2000}));
    accepted(await ledger.completeDeletion({deletionId: "delete-draft", objectsSwept: true, now: 2001}));
    expect((await ledger.getDraft("order-one"))?.payload).toBeNull();
    expect((await ledger.saveDraft({orderId: "order-one", expectedVersion: 1, payload: {children: [{displayName: "Synthetic stale"}]}, authorityRef: "authority-fixture", now: 2002})).status).toBe("rejected");
    accepted(await ledger.saveDraft({orderId: "order-one", expectedVersion: 2, payload: {children: [{displayName: "Synthetic fresh"}]}, authorityRef: "authority-fixture", now: 2003}));
    expect((await ledger.getOrder("order-one"))?.paymentState).toBe("paid");
    expect(await ledger.getRefund("order-one")).toBeNull();
  });

  it("binds scheduled draft erasure to the observed version inside the D1 transaction", async () => {
    await paid();
    accepted(await ledger.saveDraft({orderId: "order-one", expectedVersion: 0, payload: {children: [{displayName: "First"}]}, authorityRef: "authority-fixture", now: 1004}));
    accepted(await ledger.saveDraft({orderId: "order-one", expectedVersion: 1, payload: {children: [{displayName: "Fresh"}]}, authorityRef: "authority-fixture", now: 1005}));
    expect((await ledger.beginDeletion({orderId: "order-one", deletionId: "stale-draft-delete", scope: "draft", expectedDraftVersion: 1,
      externalManifestRef: "audit/stale-draft", now: 1006})).status).toBe("rejected");
    expect((await ledger.getOrder("order-one"))?.contentState).toBe("active");
    expect((await ledger.getDraft("order-one"))?.payload?.children[0]?.displayName).toBe("Fresh");
    expect(await ledger.getAction("delete:stale-draft-delete")).toBeNull();
  });

  it("records erasure cancellation at initiation so delayed cleanup cannot create a self-caused guarantee refund", async () => {
    const revision = await submitted();
    accepted(await ledger.beginDeletion({orderId: "order-one", deletionId: "early-erasure", scope: "content", externalManifestRef: "audit/early", now: revision.deadlineAt - 1}));
    expect((await ledger.getRevision(revision.id))?.terminalAt).toBe(revision.deadlineAt - 1);
    expect((await ledger.getRevision(revision.id))?.status).toBe("cancelled");
    expect((await ledger.ensureDeadlineRefund({orderId: "order-one", now: revision.deadlineAt + 100})).status).toBe("rejected");
    accepted(await ledger.completeDeletion({deletionId: "early-erasure", objectsSwept: true, now: revision.deadlineAt + 100}));
    expect((await ledger.getRevision(revision.id))?.terminalAt).toBe(revision.deadlineAt - 1);
    expect(await ledger.listOverdueOrders(revision.deadlineAt + 101)).toEqual([]);
    await expect(db.prepare("UPDATE revisions SET terminal_at=999999 WHERE id=?").bind(revision.id).run()).rejects.toThrow("immutable_revision_fact");
  });

  it("preserves delivery obligations for erasure at or after the deadline even before the first supervisor scan", async () => {
    for (const offset of [0, 1]) {
      const id = `boundary-${offset}`; const revision = await submitted(id);
      accepted(await ledger.beginDeletion({orderId: id, deletionId: `erase-${offset}`, scope: "content", externalManifestRef: `audit/boundary-${offset}`, now: revision.deadlineAt + offset}));
      if (offset === 0) expect((await ledger.ensureDeadlineRefund({orderId: id, now: revision.deadlineAt})).status).toBe("rejected");
      const obligation = accepted(await ledger.ensureDeadlineRefund({orderId: id, now: revision.deadlineAt + 2}));
      expect(obligation.reason).toBe("deadline_missed");
    }
  });

  it("emits only bounded operation outcomes and a failing telemetry sink never repeats a mutation", async () => {
    const observations: unknown[] = [];
    const observed = new OrderLedger(db, {observe(event) { observations.push(event); throw new Error("sink failed"); }});
    const result = await observed.reserveCheckout({orderId: "order-one", buyerRef: "buyer-one", attemptKey: "attempt-one", returnNonceHash: hash, policy, now});
    expect(result.status).toBe("applied"); expect(await count("orders")).toBe(1);
    expect(observations).toEqual([{operation: "checkout", outcome: "applied"}]);
  });

  it("records terminal failure before deadline, exposes bounded reconciliation reads, and preserves buyer scope", async () => {
    const revision = await submitted(); await paid("other-order", "other-buyer");
    expect((await ledger.listOrdersForBuyer("buyer-one")).map((o) => o.id)).toEqual(["order-one"]);
    expect(await ledger.listPaidBuyerRefs()).toEqual(["buyer-one", "other-buyer"]);
    expect((await ledger.getCheckoutByAttempt("attempt:order-one"))?.orderId).toBe("order-one");
    expect((await ledger.getCheckoutBySession("cs:order-one"))?.orderId).toBe("order-one");
    expect((await ledger.getCheckoutByOrder("order-one"))?.sessionRef).toBe("cs:order-one");
    expect((await ledger.listPendingRevisions()).map((r) => r.id)).toEqual([revision.id]);
    const failed = accepted(await ledger.failRevision({revisionId: revision.id, reason: "invalid_output", evidenceRef: "validation-one", now: 1006}));
    expect(failed.terminalAt).toBe(1006); expect(failed.deadlineAt).toBe(1105);
    expect((await ledger.getRefund("order-one"))?.reason).toBe("terminal_failure");
    expect(await ledger.listRefundOrders()).toEqual(["order-one"]);
    expect(await ledger.listOverdueOrders(5000)).toEqual([]);
    expect((await ledger.releaseSettledCapacity({orderId: "other-order", now: 100000})).status).toBe("rejected");
    accepted(await ledger.claimRefund({orderId: "order-one", leaseToken: "refund-one", leaseMs: 100, now: 1007}));
    accepted(await ledger.reconcileRefund({orderId: "order-one", providerRef: "re:one", state: "succeeded", creditedMinor: 999, now: 1008}));
    accepted(await ledger.releaseSettledCapacity({orderId: "order-one", now: 1009}));
    expect((await ledger.getCheckoutByOrder("order-one"))?.capacityReleasedAt).toBe(1009);
  });

  it("retains uncertain and upper-bound costs instead of treating unknown billing as free", async () => {
    const revision = await submitted(); await ledger.configureProviderLimit("fixture", 2);
    const attempt = accepted(await ledger.claimProviderAttempt({actionKey: "text:one", revisionId: revision.id, provider: "fixture", estimatedCostMicros: 70,
      leaseToken: "provider-one", leaseMs: 10, now: 1006}));
    expect((await ledger.finishProviderAttempt({attemptId: attempt.id, leaseToken: "provider-one", status: "unknown", actualCostMicros: 0, now: 1007})).status).toBe("rejected");
    accepted(await ledger.finishProviderAttempt({attemptId: attempt.id, leaseToken: "provider-one", status: "unknown", now: 1007}));
    expect((await ledger.listUncertainProviderAttempts()).map((a) => a.id)).toEqual([attempt.id]);
    accepted(await ledger.reconcileProviderAttempt({attemptId: attempt.id, status: "succeeded", outputRef: "private/recovered.json", now: 1008}));
    expect((await ledger.getProviderAttempt(attempt.id))?.actualCostMicros).toBeNull();
    expect((await ledger.claimProviderAttempt({actionKey: "audio:one", revisionId: revision.id, provider: "fixture", estimatedCostMicros: 40,
      leaseToken: "provider-two", leaseMs: 10, now: 1009})).status).toBe("rejected");
  });

  it("rejects conflicting terminal provider reconciliation evidence on replay", async () => {
    const revision = await submitted(); await ledger.configureProviderLimit("fixture", 1);
    const attempt = accepted(await ledger.claimProviderAttempt({actionKey: "text:one", revisionId: revision.id, provider: "fixture", estimatedCostMicros: 10,
      leaseToken: "provider-one", leaseMs: 10, now: 1006}));
    accepted(await ledger.finishProviderAttempt({attemptId: attempt.id, leaseToken: "provider-one", status: "unknown", now: 1007}));
    accepted(await ledger.reconcileProviderAttempt({attemptId: attempt.id, status: "succeeded", providerRef: "provider-result", outputRef: "private/output-a", actualCostMicros: 9, now: 1008}));
    expect((await ledger.reconcileProviderAttempt({attemptId: attempt.id, status: "succeeded", providerRef: "provider-result", outputRef: "private/output-b", actualCostMicros: 9, now: 1009})).status).toBe("rejected");
    expect((await ledger.reconcileProviderAttempt({attemptId: attempt.id, status: "succeeded", providerRef: "provider-result", outputRef: "private/output-a", actualCostMicros: 0, now: 1009})).status).toBe("rejected");
    expect((await ledger.reconcileProviderAttempt({attemptId: attempt.id, status: "succeeded", providerRef: "provider-result", outputRef: "private/output-a", actualCostMicros: 9, now: 1009})).status).toBe("duplicate");
  });

  it("classifies provider admission failures so only temporary capacity is retried", async () => {
    const revision=await submitted();
    const command={actionKey:'stage-a',revisionId:revision.id,provider:'fixture',estimatedCostMicros:60,leaseToken:'attempt-a',leaseMs:10,now:1006};
    expect(await ledger.claimProviderAttempt(command)).toMatchObject({status:'rejected',reason:'provider_not_configured'});
    await ledger.configureProviderLimit('fixture',1);
    const first=accepted(await ledger.claimProviderAttempt(command));
    expect(await ledger.claimProviderAttempt({...command,leaseToken:'another-worker'})).toMatchObject({status:'rejected',reason:'provider_outcome_unknown'});
    expect(await ledger.claimProviderAttempt({...command,actionKey:'stage-b',leaseToken:'attempt-b',estimatedCostMicros:5})).toMatchObject({status:'rejected',reason:'provider_capacity_busy'});
    accepted(await ledger.finishProviderAttempt({attemptId:first.id,leaseToken:first.leaseToken,status:'failed',actualCostMicros:60,now:1007}));
    expect(await ledger.claimProviderAttempt({...command,actionKey:'stage-c',leaseToken:'attempt-c',estimatedCostMicros:50})).toMatchObject({status:'rejected',reason:'provider_budget_exhausted'});
    const second=accepted(await ledger.claimProviderAttempt({...command,leaseToken:'attempt-retry',estimatedCostMicros:0,now:1008}));
    accepted(await ledger.finishProviderAttempt({attemptId:second.id,leaseToken:second.leaseToken,status:'failed',actualCostMicros:0,now:1009}));
    expect(await ledger.claimProviderAttempt({...command,leaseToken:'attempt-third',estimatedCostMicros:0,now:1010})).toMatchObject({status:'rejected',reason:'provider_attempts_exhausted'});
    expect(await ledger.claimProviderAttempt({...command,actionKey:'stage-d',leaseToken:'attempt-late',estimatedCostMicros:0,now:revision.deadlineAt})).toMatchObject({status:'rejected',reason:'provider_work_stopped'});
  });

  it("records external partial/full credits monotonically without authorizing a second automatic refund", async () => {
    const revision=await submitted();
    const partial=accepted(await ledger.recordVerifiedExternalCredit({orderId:'order-one',creditedMinor:100,disputeState:'none',evidenceRef:'external-partial',now:revision.deadlineAt+1}));
    expect(partial).toMatchObject({creditState:'partial',financialReviewRequired:true,creditedMinor:100,fulfillmentState:'cancelled'});
    expect((await ledger.getRefund('order-one'))?.amountMinor).toBe(999);
    expect((await ledger.claimRefund({orderId:'order-one',leaseToken:'additional-refund',leaseMs:10,now:revision.deadlineAt+2})).status).toBe('rejected');
    expect((await ledger.recordVerifiedExternalCredit({orderId:'order-one',creditedMinor:0,disputeState:'none',evidenceRef:'stale-credit',now:revision.deadlineAt+3})).status).toBe('rejected');
    expect((await ledger.recordVerifiedExternalCredit({orderId:'order-one',creditedMinor:1000,disputeState:'none',evidenceRef:'excess-credit',now:revision.deadlineAt+3})).status).toBe('rejected');
    const full=accepted(await ledger.recordVerifiedExternalCredit({orderId:'order-one',creditedMinor:999,disputeState:'none',evidenceRef:'external-full',now:revision.deadlineAt+3}));
    expect(full.creditState).toBe('full');
    accepted(await ledger.releaseSettledCapacity({orderId:'order-one',now:revision.deadlineAt+4}));
    expect((await ledger.getCheckoutByOrder('order-one'))?.capacityReleasedAt).not.toBeNull();
    expect(await count('refund_obligations')).toBe(1);
  });

  it("clones the active revision for a verified repair without changing the customer draft or correction allowance", async () => {
    const initial=await submitted(); await artifacts(initial,1010);
    accepted(await ledger.publishRevision({revisionId:initial.id,manifestHash:hash,accessVerifiedAt:1010,now:1011}));
    accepted(await ledger.saveDraft({orderId:'order-one',expectedVersion:1,payload:{children:[{displayName:'Unsubmitted customer edit'}]},authorityRef:'new-authority',now:1012}));
    const command={orderId:'order-one',expectedActiveRevisionId:initial.id,revisionId:'repair-one',submissionKey:'repair-key',evidenceRef:'verified-missing-audio',
      recipeVersion:'repair-recipe',estimatedRepairCostMicros:30,now:1013};
    const repair=accepted(await ledger.requestVerifiedRepair(command));
    expect(repair).toMatchObject({purpose:'repair',sourceRevisionId:initial.id,repairEvidenceRef:'verified-missing-audio',sourceDraftVersion:1,deadlineAt:1113});
    expect(repair.payload).toEqual(initial.payload); expect(repair.authorityRef).toBe(initial.authorityRef);
    expect((await ledger.getDraft('order-one'))?.payload?.children[0]?.displayName).toBe('Unsubmitted customer edit');
    expect((await ledger.getOrder('order-one'))).toMatchObject({activeRevisionId:initial.id,latestRevisionId:'repair-one',initialReadyAt:1011,correctionsUsed:0});
    expect((await ledger.requestVerifiedRepair(command)).status).toBe('duplicate');
    expect((await ledger.requestVerifiedRepair({...command,revisionId:'second-repair',submissionKey:'another-key'})).status).toBe('rejected');
    expect(await ledger.getAction('fulfill:second-repair')).toBeNull();
    expect((await ledger.submitRevision({orderId:'order-one',revisionId:'bypass',submissionKey:'bypass',expectedDraftVersion:2,purpose:'repair',repairEvidenceRef:'unscoped',recipeVersion:'recipe',now:1014}))).toMatchObject({status:'rejected',reason:'verified_repair_command_required'});
    accepted(await ledger.ensureDeadlineRefund({orderId:'order-one',now:1114}));
    expect((await ledger.getRefund('order-one'))?.reason).toBe('deadline_missed');
    expect((await ledger.getRevision(initial.id))?.deadlineAt).toBe(1105);
  });

  it("rejects unaffordable, stale and expired repair intake without any orphaned revision/outbox", async () => {
    const initial=await submitted(); await ledger.configureProviderLimit('fixture',1);
    const attempt=accepted(await ledger.claimProviderAttempt({actionKey:'initial-cost',revisionId:initial.id,provider:'fixture',estimatedCostMicros:80,leaseToken:'initial-cost-lease',leaseMs:10,now:1006}));
    accepted(await ledger.finishProviderAttempt({attemptId:attempt.id,leaseToken:attempt.leaseToken,status:'succeeded',outputRef:'private/original',actualCostMicros:80,now:1007}));
    await artifacts(initial,1010); accepted(await ledger.publishRevision({revisionId:initial.id,manifestHash:hash,accessVerifiedAt:1010,now:1011}));
    const command={orderId:'order-one',expectedActiveRevisionId:initial.id,revisionId:'repair-rejected',submissionKey:'repair-rejected',evidenceRef:'verified-defect',recipeVersion:'recipe',estimatedRepairCostMicros:30,now:1012};
    expect((await ledger.requestVerifiedRepair(command)).status).toBe('rejected');
    expect((await ledger.requestVerifiedRepair({...command,estimatedRepairCostMicros:10,expectedActiveRevisionId:'stale-source'})).status).toBe('rejected');
    expect((await ledger.requestVerifiedRepair({...command,estimatedRepairCostMicros:10,now:10000})).status).toBe('rejected');
    expect(await ledger.getRevision(command.revisionId)).toBeNull(); expect(await ledger.getAction(`fulfill:${command.revisionId}`)).toBeNull();
  });

  it("admits a verified active-delivery refund once and rejects a stale generation or correction race", async () => {
    const initial=await submitted(); await artifacts(initial,1010);
    accepted(await ledger.publishRevision({revisionId:initial.id,manifestHash:hash,accessVerifiedAt:1010,now:1011}));
    const command={orderId:'order-one',expectedActiveRevisionId:initial.id,expectedDeletionGeneration:0,evidenceRef:'verified-defect',now:1012};
    expect((await ledger.createVerifiedDeliveryRefund({...command,expectedDeletionGeneration:1})).status).toBe('rejected');
    expect(await ledger.getRefund('order-one')).toBeNull();
    const refund=accepted(await ledger.createVerifiedDeliveryRefund(command));
    expect(refund.reason).toBe('terminal_failure');
    expect((await ledger.createVerifiedDeliveryRefund(command)).status).toBe('duplicate');
    expect(await count('refund_obligations')).toBe(1);

    const other=await submitted('correcting'); await artifacts(other,1010);
    accepted(await ledger.publishRevision({revisionId:other.id,manifestHash:hash,accessVerifiedAt:1010,now:1011}));
    accepted(await ledger.submitRevision({orderId:'correcting',revisionId:'correction-active',submissionKey:'correction-active',expectedDraftVersion:1,purpose:'correction',recipeVersion:'recipe',now:1012}));
    expect((await ledger.createVerifiedDeliveryRefund({...command,orderId:'correcting',expectedActiveRevisionId:other.id,now:1013})).status).toBe('rejected');
    expect(await ledger.getAction('refund:correcting')).toBeNull();
  });

  it("keeps a verified asset defect from becoming a refund after erasure, expiry or an external credit", async () => {
    for (const id of ['erased','expired','credited']) {
      const initial=await submitted(id); await artifacts(initial,1010);
      accepted(await ledger.publishRevision({revisionId:initial.id,manifestHash:hash,accessVerifiedAt:1010,now:1011}));
      if (id==='erased') accepted(await ledger.beginDeletion({orderId:id,deletionId:'delete-ready',scope:'content',externalManifestRef:'audit/delete-ready',now:1012}));
      if (id==='credited') accepted(await ledger.recordVerifiedExternalCredit({orderId:id,creditedMinor:100,disputeState:'none',evidenceRef:'manual-credit',now:1012}));
      expect((await ledger.createVerifiedDeliveryRefund({orderId:id,expectedActiveRevisionId:initial.id,expectedDeletionGeneration:0,evidenceRef:'old-probe',now:id==='expired'?10011:1013})).status).toBe('rejected');
      expect(await ledger.getRefund(id)).toBeNull();
    }
  });
});
