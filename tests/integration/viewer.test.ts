import { env, exports } from "cloudflare:workers";
import { applyD1Migrations, introspectWorkflowInstance } from "cloudflare:test";
import { beforeAll, expect, inject, it } from "vitest";
import { createIdentityService, SYNTHETIC_OFFER } from "../../src/worker-api/services";
import { OrderLedger } from "../../src/storage/index";
import type { MutationResult } from "../../src/domain/order-types";

const ledger = new OrderLedger(env.ORDER_DB);
function accepted<T>(result: MutationResult<T>): T { if (result.status === "rejected") throw new Error(result.reason); return result.value; }
beforeAll(async () => { await applyD1Migrations(env.ORDER_DB, inject("migrations")); });

it("serves private family assets through the named viewer gateway with separate, revocable authority", async () => {
  const now = Date.now();
  const orderId = crypto.randomUUID();
  const email = `${crypto.randomUUID()}@example.invalid`;
  let code = "";
  const identity = createIdentityService(env, { mail: { mode: "synthetic", async sendOtp(message) { code = message.code; } } });
  const buyerRef = (await identity.resolveBuyerRef(email))!;
  await ledger.configureAdmission({ maxOpenOrders: 100, maxReservedCostMicros: 100_000_000, salesPaused: false }, now);
  accepted(await ledger.reserveCheckout({ orderId, buyerRef, attemptKey: `attempt-${orderId}`, returnNonceHash: "a".repeat(64), policy: SYNTHETIC_OFFER, now }));
  accepted(await ledger.attachCheckoutSession({ attemptKey: `attempt-${orderId}`, sessionRef: `cs-${orderId}`, now }));
  accepted(await ledger.recordVerifiedPayment({ provider: "fixture", eventId: `event-${orderId}`, eventHash: "b".repeat(64), attemptKey: `attempt-${orderId}`,
    sessionRef: `cs-${orderId}`, paymentRef: `pi-${orderId}`, amountMinor: 999, currency: "USD", paidAt: now, observedAt: now }));
  accepted(await ledger.saveDraft({ orderId, expectedVersion: 0, authorityRef: "synthetic-guardian",
    payload: { children: [{ displayName: "Synthetic Aurora", interest: "stars" }, { displayName: "Synthetic Rowan", interest: "drawing" }] }, now }));
  const revision = accepted(await ledger.submitRevision({ orderId, revisionId: crypto.randomUUID(), submissionKey: crypto.randomUUID(), expectedDraftVersion: 1,
    purpose: "initial", recipeVersion: "north-pole-1", now }));
  await using workflow = await introspectWorkflowInstance(env.FULFILLMENT, revision.workflowId);
  await workflow.modify(m => m.disableRetryDelays());
  await env.FULFILLMENT.create({ id: revision.workflowId, params: { orderId, revisionId: revision.id, deletionGeneration: revision.deletionGeneration } });
  await workflow.waitForStatus("complete");
  const challenge = await identity.requestOtp({ email, clientKey: "synthetic-operator", origin: env.ADULT_ORIGIN, method: "POST" });
  const buyer = await identity.verifyOtp({ challengeId: challenge.challengeId, code, clientKey: "synthetic-operator", origin: env.ADULT_ORIGIN, method: "POST" });
  expect(buyer).not.toBeNull();
  const credentials = { token: buyer!.token, csrfToken: buyer!.csrfToken, audience: "adult" as const, origin: env.ADULT_ORIGIN, method: "POST" };
  const invitation = await identity.createCapability({ ...credentials, orderId, purpose: "viewer" });
  expect(invitation).not.toBeNull();
  const base = env.VIEWER_ORIGIN;
  const preview = await exports.PresentationGateway.fetch(`${base}/api/presentation/redeem?token=${invitation!.token}`);
  expect(preview.status).toBe(404);
  expect(await identity.inspectCapability(invitation!.token)).not.toBeNull();
  const wrongOrigin = await exports.PresentationGateway.fetch(`${base}/api/presentation/redeem`, { method: "POST",
    headers: { Origin: env.ADULT_ORIGIN, "Content-Type": "application/json" }, body: JSON.stringify({ token: invitation!.token }) });
  expect(wrongOrigin.status).toBe(403);
  const opened = await exports.PresentationGateway.fetch(`${base}/api/presentation/redeem`, { method: "POST",
    headers: { Origin: base, "Content-Type": "application/json" }, body: JSON.stringify({ token: invitation!.token }) });
  expect(opened.status).toBe(200);
  const cookie = opened.headers.get("Set-Cookie")!.split(";")[0]!;
  expect(cookie).toMatch(/^santa_viewer_local=/);
  expect(opened.headers.get("Set-Cookie")).toContain("HttpOnly; SameSite=Strict");
  const manifest = await exports.PresentationGateway.fetch(`${base}/api/presentation`, { headers: { Cookie: cookie } });
  expect(manifest.status).toBe(200);
  const text = await manifest.text();
  expect(text).toContain("Synthetic Aurora");
  expect(text).toContain("Synthetic Rowan");
  for (const secret of [buyerRef, orderId, email, "amountMinor", "paymentRef", "objectKey"]) expect(text).not.toContain(secret);
  const first = await exports.PresentationGateway.fetch(`${base}/api/presentation/assets/1/letter_pdf`, { headers: { Cookie: cookie } });
  const second = await exports.PresentationGateway.fetch(`${base}/api/presentation/assets/2/letter_pdf`, { headers: { Cookie: cookie } });
  expect(first.status).toBe(200);
  expect(second.status).toBe(200);
  expect(first.headers.get("cache-control")).toBe("private, no-store");
  expect(first.headers.get("content-disposition")).toContain("santa-letter-1.pdf");
  expect(new Uint8Array(await first.arrayBuffer())).not.toEqual(new Uint8Array(await second.arrayBuffer()));
  const audio = await exports.PresentationGateway.fetch(`${base}/api/presentation/assets/2/audio_mp3`, { headers: { Cookie: cookie, Range: "bytes=0-9" } });
  expect(audio.status).toBe(206);
  expect((await audio.arrayBuffer()).byteLength).toBe(10);
  const head = await exports.PresentationGateway.fetch(`${base}/api/presentation/assets/2/audio_mp3`, { method: "HEAD", headers: { Cookie: cookie } });
  expect(head.status).toBe(200);
  expect(Number(head.headers.get("content-length"))).toBeGreaterThan(10);
  expect(await head.text()).toBe("");
  const forged = await exports.PresentationGateway.fetch(`${base}/api/presentation`, { headers: { Cookie: `santa_viewer_local=${buyer!.token}` } });
  expect(forged.status).toBe(401);
  expect(await identity.revokeCapability({ ...credentials, capabilityId: invitation!.capabilityId })).toBe(true);
  expect((await exports.PresentationGateway.fetch(`${base}/api/presentation/assets/1/letter_pdf`, { headers: { Cookie: cookie } })).status).toBe(401);
}, 60_000);

it("does not expose the named presentation gateway through the adult public entrypoint", async () => {
  const result = await exports.default.fetch(`${env.ADULT_ORIGIN}/api/presentation`);
  expect(result.status).toBe(404);
  expect(result.headers.has("Access-Control-Allow-Origin")).toBe(false);
});
