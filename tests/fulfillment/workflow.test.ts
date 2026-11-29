import { env, type WorkflowStep } from "cloudflare:workers";
import { applyD1Migrations, introspectWorkflowInstance } from "cloudflare:test";
import { beforeAll, expect, inject, it, vi } from "vitest";
import { OrderLedger } from "../../src/storage/index";
import type { MutationResult, OrderPolicy, RevisionRecord } from "../../src/domain/order-types";
import { FulfillmentRunner } from "../../src/fulfillment/runner";
import { R2ArtifactProvider } from "../../src/providers/artifacts";
import { FixtureTextProvider } from "../../src/providers/fixtures/text";
import { FixtureSpeechProvider } from "../../src/providers/fixtures/speech";
import { untraced } from "../../src/observability/operations";

const ledger = new OrderLedger(env.ORDER_DB);
const policy: OrderPolicy = {
  version: "synthetic-workflow-v1", amountMinor: 999, currency: "USD", maxChildren: 4,
  productionWindowMs: 600_000, correctionWindowMs: 604_800_000, maxCorrections: 1,
  accessWindowMs: 7_776_000_000, maxProductionCostMicros: 100_000, maxAttemptsPerAction: 3,
};
function accepted<T>(value: MutationResult<T>): T {
  if (value.status === "rejected") throw new Error(value.reason);
  return value.value;
}
async function submission(count = 1): Promise<RevisionRecord> {
  const orderId = crypto.randomUUID();
  const now = Date.now() - 100;
  const digest = "b".repeat(64);
  await ledger.configureAdmission({ maxOpenOrders: 100, maxReservedCostMicros: 100_000_000, salesPaused: false }, now);
  accepted(await ledger.reserveCheckout({ orderId, buyerRef: crypto.randomUUID(), attemptKey: `checkout-${orderId}`, returnNonceHash: digest, policy, now }));
  accepted(await ledger.attachCheckoutSession({ attemptKey: `checkout-${orderId}`, sessionRef: `cs-${orderId}`, now }));
  accepted(await ledger.recordVerifiedPayment({ provider: "fixture", eventId: `event-${orderId}`, eventHash: digest,
    attemptKey: `checkout-${orderId}`, sessionRef: `cs-${orderId}`, paymentRef: `pi-${orderId}`, amountMinor: 999,
    currency: "USD", paidAt: now, observedAt: now }));
  accepted(await ledger.saveDraft({ orderId, expectedVersion: 0, authorityRef: "synthetic-authority",
    payload: { children: Array.from({ length: count }, (_, i) => ({ displayName: `Synthetic Child ${i + 1}`, interest: "paper stars" })) }, now }));
  return accepted(await ledger.submitRevision({ orderId, revisionId: crypto.randomUUID(), submissionKey: crypto.randomUUID(), expectedDraftVersion: 1,
    purpose: "initial", recipeVersion: "north-pole-1", now }));
}

function testSteps(outputs: unknown[]): WorkflowStep {
  return { do: async (_name: string, _config: unknown, callback: () => Promise<unknown>) => {
    const output = await callback(); outputs.push(output); return output;
  } } as unknown as WorkflowStep;
}

async function runner(options: { text?: FixtureTextProvider; speech?: FixtureSpeechProvider; now?: () => number } = {}) {
  await ledger.configureProviderLimit("fixture-text", 4);
  await ledger.configureProviderLimit("fixture-speech", 4);
  await ledger.configureProviderLimit("local-pdf", 4);
  return new FulfillmentRunner({ ledger, bucket: env.PACKAGE_ASSETS,
    artifacts: new R2ArtifactProvider(env.PACKAGE_ASSETS, { allowSynthetic: true }),
    text: options.text ?? new FixtureTextProvider(), speech: options.speech ?? new FixtureSpeechProvider(),
    textProviderName: "fixture-text", speechProviderName: "fixture-speech",
    textCostUpperBoundMicros: 1_000, speechCostUpperBoundMicros: 2_000,
    allowSynthetic: true, tracing: untraced, ...(options.now ? { now: options.now } : {}),
  });
}

beforeAll(async () => { await applyD1Migrations(env.ORDER_DB, inject("migrations")); });

it("runs the native durable Workflow and publishes all twelve maximum-family assets", async () => {
  const revision = await submission(4);
  await using instance = await introspectWorkflowInstance(env.FULFILLMENT, revision.workflowId);
  await instance.modify(modifier => modifier.disableRetryDelays());
  await env.FULFILLMENT.create({ id: revision.workflowId, params: {
    orderId: revision.orderId, revisionId: revision.id, deletionGeneration: revision.deletionGeneration,
  } });
  await instance.waitForStatus("complete");
  expect(await instance.getOutput()).toEqual({ status: "ready", assets: 12 });
  const completed = await ledger.getRevision(revision.id);
  expect(completed?.status).toBe("ready");
  expect(completed?.deadlineAt).toBe(revision.deadlineAt);
  expect(await ledger.listArtifacts(revision.id)).toHaveLength(12);
  const outputs = await Promise.all(["verify-entitlement", "text-1", "pdf-1", "audio-1", "validate-and-publish"].map(name => instance.waitForStepResult({ name })));
  const serialized = JSON.stringify(outputs);
  expect(serialized).not.toContain("Synthetic Child");
  expect(serialized).not.toContain("paper stars");
  expect(serialized).not.toContain("audioScript");
}, 60_000);

it("replays from durable provider receipts without paying for generation twice", async () => {
  const revision = await submission();
  const text = new FixtureTextProvider();
  const speech = new FixtureSpeechProvider();
  const textCall = vi.spyOn(text, "generate");
  const speechCall = vi.spyOn(speech, "synthesize");
  const subject = await runner({ text, speech });
  const params = { orderId: revision.orderId, revisionId: revision.id, deletionGeneration: revision.deletionGeneration };
  expect(await subject.run(params, revision.workflowId, testSteps([]))).toEqual({ status: "ready", assets: 3 });
  expect(await subject.run(params, revision.workflowId, testSteps([]))).toEqual({ status: "ready", assets: 3 });
  expect(textCall).toHaveBeenCalledTimes(1);
  expect(speechCall).toHaveBeenCalledTimes(1);
}, 30_000);

it("does not blindly retry an ambiguous paid generation request", async () => {
  const revision = await submission();
  const text = new FixtureTextProvider(["timeout_after_acceptance"]);
  const call = vi.spyOn(text, "generate");
  const subject = await runner({ text });
  const params = { orderId: revision.orderId, revisionId: revision.id, deletionGeneration: revision.deletionGeneration };
  await expect(subject.run(params, revision.workflowId, testSteps([]))).rejects.toThrow("provider_unknown");
  await expect(subject.run(params, revision.workflowId, testSteps([]))).rejects.toThrow("provider_unknown");
  expect(call).toHaveBeenCalledTimes(1);
  const unknown = await ledger.listUncertainProviderAttempts();
  expect(unknown.some(attempt => attempt.revisionId === revision.id)).toBe(true);
  expect((await ledger.getRevision(revision.id))?.status).not.toBe("ready");
});

it("starts no new billable step after the immutable deadline and records an independent refund", async () => {
  const revision = await submission();
  const text = new FixtureTextProvider();
  const call = vi.spyOn(text, "generate");
  const subject = await runner({ text, now: () => revision.deadlineAt + 1 });
  const params = { orderId: revision.orderId, revisionId: revision.id, deletionGeneration: revision.deletionGeneration };
  await expect(subject.run(params, revision.workflowId, testSteps([]))).rejects.toThrow("state_conflict");
  expect(call).not.toHaveBeenCalled();
  const refund = accepted(await ledger.ensureDeadlineRefund({ orderId: revision.orderId, now: revision.deadlineAt + 1 }));
  expect(refund.reason).toBe("deadline_missed");
  expect(refund.amountMinor).toBe(999);
});

it("rejects a mismatched workflow ID before any provider or artifact call", async () => {
  const revision = await submission();
  const text = new FixtureTextProvider();
  const call = vi.spyOn(text, "generate");
  const subject = await runner({ text });
  await expect(subject.run({ orderId: revision.orderId, revisionId: revision.id, deletionGeneration: revision.deletionGeneration }, "wrong-instance", testSteps([]))).rejects.toThrow("state_conflict");
  expect(call).not.toHaveBeenCalled();
  expect(await ledger.listArtifacts(revision.id)).toHaveLength(0);
});

it("records a permanent provider rejection without purchasing another attempt", async () => {
  const revision = await submission();
  const text = new FixtureTextProvider(["reject"]);
  const call = vi.spyOn(text, "generate");
  const subject = await runner({ text });
  const params = { orderId: revision.orderId, revisionId: revision.id, deletionGeneration: revision.deletionGeneration };
  await expect(subject.run(params, revision.workflowId, testSteps([]))).rejects.toThrow("provider_rejected");
  await expect(subject.run(params, revision.workflowId, testSteps([]))).rejects.toThrow("state_conflict");
  expect(call).toHaveBeenCalledTimes(1);
  expect((await ledger.getRefund(revision.orderId))?.reason).toBe("terminal_failure");
});

it("retries a proven transient rejection within the permanent attempt budget", async () => {
  const revision = await submission();
  const text = new FixtureTextProvider(["rate_limit"]);
  const call = vi.spyOn(text, "generate");
  const subject = await runner({ text });
  const params = { orderId: revision.orderId, revisionId: revision.id, deletionGeneration: revision.deletionGeneration };
  await expect(subject.run(params, revision.workflowId, testSteps([]))).rejects.toThrow("provider_failed");
  expect(await subject.run(params, revision.workflowId, testSteps([]))).toEqual({status:"ready",assets:3});
  expect(call).toHaveBeenCalledTimes(2);
  expect(await ledger.getRefund(revision.orderId)).toBeNull();
});
