import { env } from "cloudflare:workers";
import { applyD1Migrations, createExecutionContext, waitOnExecutionContext } from "cloudflare:test";
import { beforeAll, describe, expect, inject, it } from "vitest";
import { handleAdultRequest, type AdultAppOverrides } from "../../src/worker-api/app";
import { sha256 } from "../../src/worker-api/http";
import { SYNTHETIC_OFFER, createAdultServices } from "../../src/worker-api/services";
import { SYNTHETIC_IDENTITY_POLICY } from "../../src/identity/types";
import { STRIPE_API_VERSION } from "../../src/providers/stripe";
import { signFixtureWebhook } from "../../src/providers/webhook-signature";
import type { ProviderFetch } from "../../src/providers/http";
import { OrderLedger } from "../../src/storage/order-ledger";
import { createOperationsService } from "../../src/operations/runtime";
import type { ArtifactKind, MutationResult, RevisionRecord } from "../../src/domain/order-types";
import type { OtpMailTransport } from "../../src/identity/index";

const ORIGIN = "http://localhost:8787";
const START = Date.UTC(2026, 10, 28, 12);
type Mail = Parameters<OtpMailTransport["sendOtp"]>[0];
interface Result { response: Response; body: Record<string, unknown> | null }

beforeAll(async () => { await applyD1Migrations(env.ORDER_DB, inject("migrations")); });

function applied<T>(result: MutationResult<T>): T {
  if (result.status === "rejected") throw new Error(`Synthetic transition rejected: ${result.reason}`);
  return result.value;
}

function bodyOf(result: Result): Record<string, unknown> {
  if (!result.body) throw new Error("Expected a JSON fixture response");
  return result.body;
}

function status(result: Result, expected: number): void {
  expect(result.response.status, JSON.stringify(result.body)).toBe(expected);
}

function fixture(environment: AdultApiEnv = env, extraOverrides: AdultAppOverrides = {}) {
  const clock = { now: START };
  const mail: Mail[] = [];
  const dispatched: RevisionRecord[] = [];
  const overrides: AdultAppOverrides = {
    clock: () => clock.now,
    mail: { mode: environment.APP_MODE === "synthetic" ? "synthetic" : "approved", async sendOtp(message) { mail.push(message); } },
    async dispatch(_environment, revision) { dispatched.push(revision); },
    ...extraOverrides,
  };
  const ledger = new OrderLedger(env.ORDER_DB);
  return { clock, mail, dispatched, overrides, ledger, environment, origin: String(environment.ADULT_ORIGIN) };
}
type Fixture = ReturnType<typeof fixture>;

class Browser {
  readonly cookies = new Map<string, string>();
  csrfToken: string | null = null;
  readonly client = crypto.randomUUID();

  constructor(readonly fixture: Fixture) {}

  async call(method: string, path: string, body?: unknown, extra: { origin?: string | null; csrf?: string | null; headers?: Record<string, string>; raw?: string } = {}): Promise<Result> {
    const headers = new Headers(extra.headers);
    if (!["GET", "HEAD"].includes(method)) {
      const origin = extra.origin === undefined ? this.fixture.origin : extra.origin;
      if (origin !== null) headers.set("Origin", origin);
      headers.set("Content-Type", "application/json");
    }
    const csrf = extra.csrf === undefined ? this.csrfToken : extra.csrf;
    if (csrf) headers.set("x-csrf-token", csrf);
    headers.set("x-synthetic-client", this.client);
    if (this.cookies.size) headers.set("Cookie", [...this.cookies].map(([name, value]) => `${name}=${value}`).join("; "));
    const request = new Request(new URL(path, this.fixture.origin), { method, headers,
      ...(!["GET", "HEAD"].includes(method) ? { body: extra.raw ?? JSON.stringify(body ?? {}) } : {}),
    });
    const ctx = createExecutionContext();
    const response = await handleAdultRequest(request, this.fixture.environment, ctx, this.fixture.overrides);
    await waitOnExecutionContext(ctx);
    const cookie = response.headers.get("set-cookie");
    if (cookie) {
      const pair = cookie.split(";", 1)[0]!;
      const separator = pair.indexOf("=");
      const name = pair.slice(0, separator);
      const value = pair.slice(separator + 1);
      if (/Max-Age=0(?:;|$)/.test(cookie)) this.cookies.delete(name);
      else this.cookies.set(name, value);
    }
    const parsed = method !== "HEAD" && response.headers.get("content-type")?.includes("application/json")
      ? await response.clone().json<Record<string, unknown>>() : null;
    if (parsed && typeof parsed.csrfToken === "string") this.csrfToken = parsed.csrfToken;
    return { response, body: parsed };
  }
}

async function purchase(browser: Browser, email = `${crypto.randomUUID()}@example.invalid`) {
  const checkout = await browser.call("POST", "/api/checkout", { email, attemptKey: crypto.randomUUID() });
  status(checkout, 201);
  const orderId = String(bodyOf(checkout).orderId);
  const paid = await browser.call("POST", "/api/fixtures/checkout/pay", { orderId });
  status(paid, 200);
  const returned = await browser.call("POST", "/api/checkout/return", { orderId });
  status(returned, 200);
  return { orderId, email, checkout, returned };
}

async function mailboxLogin(browser: Browser, email: string) {
  const requested = await browser.call("POST", "/api/auth/otp/request", { email });
  status(requested, 200);
  const challengeId = bodyOf(requested).challengeId;
  const mail = browser.fixture.mail.find(item => item.challengeId === challengeId);
  if (!mail) throw new Error("Expected an injected synthetic OTP delivery");
  expect(bodyOf(requested)).not.toHaveProperty("code");
  const verified = await browser.call("POST", "/api/auth/otp/verify", { challengeId, code: mail.code });
  status(verified, 200);
  expect(bodyOf(verified)).not.toHaveProperty("token");
  expect(bodyOf(verified)).not.toHaveProperty("code");
  return verified;
}

async function draftAndSubmit(browser: Browser, orderId: string, children = [{ displayName: "Synthetic Juniper" }]) {
  const saved = await browser.call("PATCH", `/api/orders/${orderId}/draft`, { expectedVersion: 0, authorityConfirmed: true, children });
  status(saved, 200);
  const submitted = await browser.call("POST", `/api/orders/${orderId}/submit`, { expectedDraftVersion: 1, submissionKey: crypto.randomUUID() });
  status(submitted, 202);
  const revision = bodyOf(submitted).revision as { id: string };
  return revision.id;
}

/** Synthetic byte fixtures isolate HTTP authorization/range behavior from renderer tests. */
async function publishByteFixtures(context: Fixture, revisionId: string) {
  const revision = await context.ledger.getRevision(revisionId);
  if (!revision) throw new Error("Missing synthetic revision");
  const assets = new Map<string, Uint8Array>();
  context.clock.now += 1;
  for (let slot = 0; slot < revision.childCount; slot++) {
    for (const kind of ["letter_pdf", "certificate_pdf", "audio_mp3"] as const) {
      const bytes = new TextEncoder().encode(`synthetic-byte-fixture-child-${slot + 1}-${kind}`);
      const objectKey = `synthetic-http/${revision.id}/${slot}/${kind}`;
      await env.PACKAGE_ASSETS.put(objectKey, bytes);
      applied(await context.ledger.recordArtifact({ revisionId, childSlot: slot, kind, objectKey,
        sha256: await sha256(bytes), byteLength: bytes.length, mimeType: kind === "audio_mp3" ? "audio/mpeg" : "application/pdf",
        verifiedAt: context.clock.now, deletionGeneration: revision.deletionGeneration, now: context.clock.now }));
      assets.set(`${slot + 1}/${kind}`, bytes);
    }
  }
  applied(await context.ledger.publishRevision({ revisionId, manifestHash: await sha256(`synthetic-manifest-${revisionId}`),
    accessVerifiedAt: context.clock.now, now: context.clock.now }));
  return assets;
}

describe("adult API purchase and access boundaries", () => {
  it("preserves pay-first access, nonce isolation and one immutable submission", async () => {
    const context = fixture();
    const browser = new Browser(context);
    const bought = await purchase(browser);
    expect(bought.checkout.response.headers.get("set-cookie")).toContain("HttpOnly; SameSite=Lax");
    expect(bought.returned.response.headers.get("set-cookie")).toContain("HttpOnly; SameSite=Strict");
    expect(bought.returned.response.headers.get("set-cookie")).not.toContain("Domain=");
    expect(bodyOf(bought.returned)).not.toHaveProperty("token");
    expect(context.dispatched).toHaveLength(0);
    const receiptObject = await env.PACKAGE_ASSETS.get(`provider-fixtures/payments/${bought.orderId}.json`);
    expect(receiptObject).not.toBeNull();
    const receipt = await receiptObject!.json<Record<string, unknown>>();
    expect(receipt).toMatchObject({ version: 1, orderId: bought.orderId, amountMinor: 999, currency: "USD" });
    expect(JSON.stringify(receipt)).not.toContain(bought.email);
    const repeatedPayment = await browser.call("POST", "/api/fixtures/checkout/pay", { orderId: bought.orderId });
    status(repeatedPayment, 200);
    expect(await (await env.PACKAGE_ASSETS.get(`provider-fixtures/payments/${bought.orderId}.json`))!.json()).toEqual(receipt);
    expect((await context.ledger.getOrder(bought.orderId))?.latestRevisionId).toBeNull();
    const details = await browser.call("GET", `/api/orders/${bought.orderId}`);
    status(details, 200);
    expect(bodyOf(details).revision).toBeNull();
    const saved = await browser.call("PATCH", `/api/orders/${bought.orderId}/draft`, {
      expectedVersion: 0, authorityConfirmed: true, children: [{ displayName: "Synthetic Rowan" }],
    });
    status(saved, 200);
    const submission = { expectedDraftVersion: 1, submissionKey: crypto.randomUUID() };
    const first = await browser.call("POST", `/api/orders/${bought.orderId}/submit`, submission);
    const repeated = await browser.call("POST", `/api/orders/${bought.orderId}/submit`, submission);
    status(first, 202);
    status(repeated, 202);
    expect(bodyOf(first).revision).toEqual(bodyOf(repeated).revision);
    expect(await env.ORDER_DB.prepare("SELECT COUNT(*) AS n FROM revisions WHERE order_id = ?").bind(bought.orderId).first("n")).toBe(1);
    expect(await env.ORDER_DB.prepare("SELECT COUNT(*) AS n FROM outbox_actions WHERE order_id = ? AND kind = 'fulfill'").bind(bought.orderId).first("n")).toBe(1);
  });

  it("rejects order-only payment return, foreign origins, missing CSRF, and oversized input", async () => {
    const context = fixture();
    const owner = new Browser(context);
    const bought = await purchase(owner);
    const unrelated = new Browser(context);
    status(await unrelated.call("POST", "/api/checkout/return", { orderId: bought.orderId }), 403);
    status(await unrelated.call("POST", "/api/fixtures/checkout/pay", { orderId: bought.orderId }), 403);
    status(await owner.call("POST", "/api/checkout", { email: "fictional@example.invalid", attemptKey: crypto.randomUUID() }, { origin: "https://hostile.invalid" }), 403);
    status(await owner.call("PATCH", `/api/orders/${bought.orderId}/draft`, { expectedVersion: 0, authorityConfirmed: true, children: [{ displayName: "Fixture" }] }, { csrf: null }), 403);
    status(await owner.call("PATCH", `/api/orders/${bought.orderId}/draft`, {}, { raw: " ".repeat(40_000) }), 413);
    expect(await context.ledger.getDraft(bought.orderId)).toBeNull();
  });

  it("gives a checkout using an existing email access only to its new order", async () => {
    const context = fixture();
    const original = new Browser(context);
    const first = await purchase(original);
    const nextBrowser = new Browser(context);
    const second = await purchase(nextBrowser, first.email);
    status(await nextBrowser.call("GET", `/api/orders/${first.orderId}`), 404);
    status(await nextBrowser.call("GET", "/api/account/orders"), 403);
    status(await nextBrowser.call("GET", `/api/orders/${second.orderId}`), 200);
    await mailboxLogin(nextBrowser, first.email);
    const listed = await nextBrowser.call("GET", "/api/account/orders");
    status(listed, 200);
    const orders = bodyOf(listed).orders as { id: string }[];
    expect(orders.map(order => order.id)).toEqual(expect.arrayContaining([first.orderId, second.orderId]));
  });

  it("recovers a paid order without its checkout redirect using mailbox verification", async () => {
    const context = fixture();
    const browser = new Browser(context);
    const email = `${crypto.randomUUID()}@example.invalid`;
    const checkout = await browser.call("POST", "/api/checkout", { email, attemptKey: crypto.randomUUID() });
    status(checkout, 201);
    const orderId = String(bodyOf(checkout).orderId);
    status(await browser.call("POST", "/api/fixtures/checkout/pay", { orderId }), 200);
    const recovered = new Browser(context);
    await mailboxLogin(recovered, email);
    status(await recovered.call("GET", `/api/orders/${orderId}`), 200);
    const preference = await recovered.call("POST", "/api/account/preferences", { remindersAllowed: false });
    status(preference, 200);
    expect(bodyOf(preference)).toEqual({ remindersAllowed: false });
    expect(bodyOf(await recovered.call("GET", "/api/account/preferences"))).toEqual({ remindersAllowed: false });
    status(await recovered.call("POST", "/api/auth/logout", {}), 200);
    status(await recovered.call("GET", `/api/orders/${orderId}`), 401);
  });

  it("never turns an unfinished paid checklist into an inactivity refund", async () => {
    const context = fixture();
    const buyer = new Browser(context);
    const bought = await purchase(buyer);
    context.clock.now += 365 * 24 * 60 * 60_000;
    await mailboxLogin(buyer, bought.email);
    const help = await buyer.call("POST", `/api/orders/${bought.orderId}/help`, {});
    status(help, 200);
    expect(bodyOf(help).refund).toBeNull();
    const order = await context.ledger.getOrder(bought.orderId);
    expect(order?.paymentState).toBe("paid");
    expect(order?.refundState).toBe("none");
    expect(order?.latestRevisionId).toBeNull();
  });

  it("lets a grandparent delegate without a recipient email and keeps helper billing isolated", async () => {
    const context = fixture();
    const buyer = new Browser(context);
    const bought = await purchase(buyer);
    const invitation = await buyer.call("POST", `/api/orders/${bought.orderId}/invitations`, {});
    status(invitation, 201);
    const token = new URL(String(bodyOf(invitation).url)).hash.slice(1);
    const helper = new Browser(context);
    status(await helper.call("GET", "/api/helper/claim"), 404);
    const claimed = await helper.call("POST", "/api/helper/claim", { token });
    status(claimed, 200);
    expect(bodyOf(claimed).orderId).toBe(bought.orderId);
    const read = await helper.call("GET", `/api/orders/${bought.orderId}`);
    status(read, 200);
    const order = bodyOf(read).order as Record<string, unknown>;
    expect(order).not.toHaveProperty("amountMinor");
    expect(order).not.toHaveProperty("refundState");
    expect(order).not.toHaveProperty("buyerRef");
    status(await helper.call("POST", `/api/orders/${bought.orderId}/help`, {}), 404);
    status(await helper.call("POST", `/api/orders/${bought.orderId}/invitations`, {}), 404);
    status(await buyer.call("POST", `/api/orders/${bought.orderId}/sharing/revoke`, { capabilityId: bodyOf(invitation).capabilityId }), 200);
    status(await helper.call("GET", `/api/orders/${bought.orderId}`), 403);
  });

  it("keeps accepted checkout payment and paid access working when new sales pause", async () => {
    const context = fixture();
    const existing = new Browser(context);
    const checkout = await existing.call("POST", "/api/checkout", { email: `${crypto.randomUUID()}@example.invalid`, attemptKey: crypto.randomUUID() });
    status(checkout, 201);
    const orderId = String(bodyOf(checkout).orderId);
    await context.ledger.configureAdmission({ maxOpenOrders: 100, maxReservedCostMicros: 100_000_000, salesPaused: true }, context.clock.now);
    try {
      expect(bodyOf(await existing.call("GET", "/api/config")).salesEnabled).toBe(false);
      status(await new Browser(context).call("POST", "/api/checkout", { email: "another@example.invalid", attemptKey: crypto.randomUUID() }), 503);
      status(await existing.call("POST", "/api/fixtures/checkout/pay", { orderId }), 200);
      status(await existing.call("POST", "/api/checkout/return", { orderId }), 200);
      status(await existing.call("GET", `/api/orders/${orderId}`), 200);
    } finally {
      await context.ledger.configureAdmission({ maxOpenOrders: 100, maxReservedCostMicros: 100_000_000, salesPaused: false }, context.clock.now);
    }
  });
});

describe("private package HTTP behavior", () => {
  it("serves the correct sibling with private GET, HEAD, byte ranges and cross-order denial", async () => {
    const context = fixture();
    const owner = new Browser(context);
    const bought = await purchase(owner);
    const revisionId = await draftAndSubmit(owner, bought.orderId, [{ displayName: "Synthetic Juniper" }, { displayName: "Synthetic Rowan" }]);
    const bytes = await publishByteFixtures(context, revisionId);
    const order = await owner.call("GET", `/api/orders/${bought.orderId}`);
    const assets = bodyOf(order).assets as { slot: number; kind: ArtifactKind; url: string }[];
    expect(assets.map(asset => asset.slot)).toEqual([1, 1, 1, 2, 2, 2]);
    for (const slot of [1, 2]) {
      const route = `/api/orders/${bought.orderId}/assets/${slot}/letter_pdf`;
      const full = await owner.call("GET", route);
      status(full, 200);
      expect(new Uint8Array(await full.response.arrayBuffer())).toEqual(bytes.get(`${slot}/letter_pdf`));
      expect(full.response.headers.get("content-disposition")).toContain(`santa-letter-${slot}.pdf`);
      expect(full.response.headers.get("content-disposition")).not.toContain("Juniper");
      expect(full.response.headers.get("cache-control")).toBe("private, no-store");
      const expected = bytes.get(`${slot}/letter_pdf`)!;
      const head = await owner.call("HEAD", route);
      status(head, 200);
      expect(await head.response.text()).toBe("");
      expect(head.response.headers.get("content-length")).toBe(String(expected.length));
      const ranged = await owner.call("GET", route, undefined, { headers: { Range: "bytes=2-5" } });
      status(ranged, 206);
      expect(new Uint8Array(await ranged.response.arrayBuffer())).toEqual(expected.slice(2, 6));
      const suffix = await owner.call("GET", route, undefined, { headers: { Range: "bytes=-4" } });
      status(suffix, 206);
      expect(new Uint8Array(await suffix.response.arrayBuffer())).toEqual(expected.slice(-4));
      const open = await owner.call("HEAD", route, undefined, { headers: { Range: "bytes=3-" } });
      status(open, 206);
      expect(open.response.headers.get("content-range")).toBe(`bytes 3-${expected.length - 1}/${expected.length}`);
      for (const range of ["bytes=9999-", "bytes=0-1,3-4", "bytes=-0", "bytes=5-2"]) {
        const invalid = await owner.call("GET", route, undefined, { headers: { Range: range } });
        status(invalid, 416);
        expect(invalid.response.headers.get("content-range")).toBe(`bytes */${expected.length}`);
      }
    }
    const unrelated = new Browser(context);
    await purchase(unrelated);
    status(await unrelated.call("GET", `/api/orders/${bought.orderId}/assets/1/letter_pdf`), 404);
    status(await unrelated.call("HEAD", `/api/orders/${bought.orderId}/assets/2/audio_mp3`), 404);
  });

  it("preserves the original package during a bounded correction", async () => {
    const context = fixture();
    const buyer = new Browser(context);
    const bought = await purchase(buyer);
    const originalId = await draftAndSubmit(buyer, bought.orderId);
    await publishByteFixtures(context, originalId);
    const updated = await buyer.call("PATCH", `/api/orders/${bought.orderId}/draft`, {
      expectedVersion: 1, authorityConfirmed: true, children: [{ displayName: "Synthetic Corrected Name" }],
    });
    status(updated, 200);
    const correction = await buyer.call("POST", `/api/orders/${bought.orderId}/corrections`, { expectedDraftVersion: 2, submissionKey: crypto.randomUUID() });
    status(correction, 202);
    expect((await context.ledger.getOrder(bought.orderId))?.activeRevisionId).toBe(originalId);
    status(await buyer.call("GET", `/api/orders/${bought.orderId}/assets/1/letter_pdf`), 200);
    status(await buyer.call("POST", `/api/orders/${bought.orderId}/corrections`, { expectedDraftVersion: 2, submissionKey: crypto.randomUUID() }), 409);
    const original = await context.ledger.getRevision(originalId);
    expect(original?.deadlineAt).toBe(START + SYNTHETIC_OFFER.productionWindowMs);
  });

  it("creates one durable deadline refund through authenticated delivery help without claiming money returned", async () => {
    const context = fixture();
    const buyer = new Browser(context);
    const bought = await purchase(buyer);
    await draftAndSubmit(buyer, bought.orderId);
    status(await buyer.call("POST", `/api/orders/${bought.orderId}/help`, {}), 404);
    await mailboxLogin(buyer, bought.email);
    context.clock.now = START + SYNTHETIC_OFFER.productionWindowMs + 1;
    const results = await Promise.all([buyer.call("POST", `/api/orders/${bought.orderId}/help`, {}), buyer.call("POST", `/api/orders/${bought.orderId}/help`, {})]);
    for (const result of results) {
      status(result, 200);
      expect((bodyOf(result).refund as { state: string }).state).toBe("eligible");
    }
    expect(await env.ORDER_DB.prepare("SELECT COUNT(*) AS n FROM refund_obligations WHERE order_id = ?").bind(bought.orderId).first("n")).toBe(1);
    expect((await context.ledger.getOrder(bought.orderId))?.stopBillableAt).not.toBeNull();
  });
});

/** Entire configuration below is a private-test simulation; no provider is contacted. */
function stagingEnvironment(changes: Record<string, unknown> = {}): AdultApiEnv {
  return {...env,
    APP_MODE: "staging", ADULT_ORIGIN: "https://adults.example.invalid", VIEWER_ORIGIN: "https://magic.example.invalid",
    IDENTITY_PEPPER: "1734a78cb9fd92e70c24856fad1d40b3d594f610a5bb02d57ae8cc090519a47b",
    IDENTITY_POLICY: JSON.stringify(SYNTHETIC_IDENTITY_POLICY), OFFER_POLICY: JSON.stringify(SYNTHETIC_OFFER),
    OFFER_AMOUNT_MINOR: "999", OFFER_VERSION: SYNTHETIC_OFFER.version,
    CONTACT_ENCRYPTION_KEY: "b1848ff9d97576adc12f12af1650bca329dbe22bdc38af623409d2cd19f41756",
    CONTACT_ENCRYPTION_KEY_VERSION: "staging-fixture-v1",
    CHECKOUT_POLICY: JSON.stringify({windowMs:60_000,perClient:100,global:1_000}),
    TEST_CHECKOUT_ENABLED: "true", STAGING_APPROVALS: JSON.stringify({testAccount:true,privateAccess:true,budget:true,resourceIsolation:true,syntheticDataOnly:true}),
    RELEASE_GATES: JSON.stringify({childData:true,providers:true}), PAYMENT_APPROVAL_VERSION: "test-payment-review",
    STRIPE_SECRET_KEY: "sk_test_fixture", STRIPE_WEBHOOK_SECRET: "whsec_fixture", STRIPE_PRICE_ID: "price_fixture",
    GENERATION_RECIPE_VERSION: "staging-fixture-recipe",
    AUTHORITY_POLICY: JSON.stringify({version:"test-authority-v1",method:"approved-adult-assertion",approvalRef:"synthetic-review-record",
      notice:"Test configuration only: all details are fictional. This notice simulates a separately reviewed adult authority method.",expiresInMs:60*60_000}),
    ...changes,
  } as unknown as AdultApiEnv;
}

function stripeHttpFixture() {
  const sessions = new Map<string, Record<string, unknown>>();
  let creates = 0;
  let unknownCreate = false;
  const fetcher: ProviderFetch = async (input, init) => {
    const url = new URL(String(input));
    expect(url.origin).toBe("https://api.stripe.com");
    let session: Record<string, unknown> | undefined;
    if (url.pathname === "/v1/checkout/sessions" && init?.method === "POST") {
      creates++;
      const form = new URLSearchParams(String(init.body));
      const attemptId = form.get("client_reference_id")!;
      const reference = `cs_test_${attemptId.replace(/-/g,"_")}`;
      session = sessions.get(reference);
      if (!session) {
        session = {id:reference,object:"checkout.session",livemode:false,mode:"payment",currency:"usd",amount_total:999,
          metadata:{attempt_id:attemptId,offer_version:SYNTHETIC_OFFER.version},client_reference_id:attemptId,
          line_items:{has_more:false,data:[{quantity:1,price:{id:"price_fixture"}}]},
          status:"open",payment_status:"unpaid",url:`https://checkout.stripe.com/c/pay/${reference}`};
        sessions.set(reference,session);
      }
      if (unknownCreate) throw new Error("synthetic_transport_uncertainty");
    } else if (init?.method === "GET") session = sessions.get(url.pathname.split("/").at(-1)!);
    return new Response(JSON.stringify(session ?? {error:"fixture_not_found"}),{status:session ? 200 : 404,headers:{"content-type":"application/json"}});
  };
  return {fetcher,sessions,get creates(){return creates;},setUnknownCreate(value:boolean){unknownCreate=value;},
    paid(reference:string) {const session=sessions.get(reference)!; session.status="complete";session.payment_status="paid";session.payment_intent=`pi_${reference.slice(3)}`;session.url=null;},
    expire(reference:string) {const session=sessions.get(reference)!;session.status="expired";session.url=null;},
  };
}

async function testCheckout(context: Fixture, browser: Browser, attemptKey = crypto.randomUUID()) {
  await context.ledger.configureAdmission({maxOpenOrders:100,maxReservedCostMicros:100_000_000,salesPaused:false},context.clock.now);
  const email = `${crypto.randomUUID()}@example.invalid`;
  const response = await browser.call("POST","/api/checkout",{email,attemptKey});
  return {response,email,attemptKey,orderId:String(bodyOf(response).orderId)};
}

describe("configured payment and authority integration",()=>{
  it("uses hosted checkout, verifies a signed paid event once and recovers order-scoped browser access",async()=>{
    const stripe = stripeHttpFixture();
    const context = fixture(stagingEnvironment(),{paymentFetch:stripe.fetcher});
    const browser = new Browser(context);
    const checkout = await testCheckout(context,browser);
    status(checkout.response,201);
    expect(bodyOf(checkout.response).checkoutUrl).toMatch(/^https:\/\/checkout\.stripe\.com\//);
    expect(checkout.response.response.headers.get("set-cookie")).toContain("__Host-santa_checkout=");
    expect(checkout.response.response.headers.get("set-cookie")).toContain("Secure");
    expect((await context.ledger.getOrder(checkout.orderId))?.paymentState).toBe("pending");
    status(await browser.call("POST","/api/fixtures/checkout/pay",{orderId:checkout.orderId}),404);
    const reservation = (await context.ledger.getCheckoutByOrder(checkout.orderId))!;
    stripe.paid(reservation.sessionRef!);
    const raw = JSON.stringify({id:`evt_${crypto.randomUUID().replace(/-/g,"_")}`,object:"event",livemode:false,
      api_version:STRIPE_API_VERSION,created:Math.floor(context.clock.now/1000),type:"checkout.session.completed",data:{object:{id:reservation.sessionRef}}});
    const header = await signFixtureWebhook(raw,"whsec_fixture",context.clock.now);
    const webhook = new Browser(context);
    status(await webhook.call("POST","/api/webhooks/stripe",undefined,{origin:null,raw,headers:{"stripe-signature":"invalid"}}),400);
    const first = await webhook.call("POST","/api/webhooks/stripe",undefined,{origin:null,raw,headers:{"stripe-signature":header}});
    const duplicate = await webhook.call("POST","/api/webhooks/stripe",undefined,{origin:null,raw,headers:{"stripe-signature":header}});
    status(first,200); status(duplicate,200);
    expect(await env.ORDER_DB.prepare("SELECT COUNT(*) AS n FROM ledger_events WHERE order_id=? AND kind='payment_confirmed'").bind(checkout.orderId).first("n")).toBe(1);
    const returned = await browser.call("POST","/api/checkout/return",{orderId:checkout.orderId});
    status(returned,200);
    expect(bodyOf(returned).principal).toMatchObject({role:"checkout",orderId:checkout.orderId});
    status(await browser.call("GET","/api/account/orders"),403);
    status(await browser.call("PATCH",`/api/orders/${checkout.orderId}/draft`,{expectedVersion:0,authorityConfirmed:true,children:[{displayName:"Synthetic Rowan"}]}),403);
    const authority = await browser.call("GET",`/api/orders/${checkout.orderId}/authority`);
    status(authority,200); expect(bodyOf(authority).accepted).toBe(false);
    const policy = bodyOf(authority).policy as {version:string;notice:string};
    expect(policy.notice).toContain("all details are fictional");
    status(await browser.call("POST",`/api/orders/${checkout.orderId}/authority`,{policyVersion:"obsolete",confirmed:true}),400);
    status(await browser.call("POST",`/api/orders/${checkout.orderId}/authority`,{policyVersion:policy.version,confirmed:true}),200);
    status(await browser.call("PATCH",`/api/orders/${checkout.orderId}/draft`,{expectedVersion:0,children:[{displayName:"Synthetic Rowan"}]}),200);
    const saved = (await context.ledger.getDraft(checkout.orderId))!;
    expect(saved.authorityRef).toMatch(/^authority:/);
    status(await browser.call("POST",`/api/orders/${checkout.orderId}/submit`,{expectedDraftVersion:1,submissionKey:crypto.randomUUID()}),202);
    expect(context.dispatched[0]?.recipeVersion).toBe("staging-fixture-recipe");
    const changed = stagingEnvironment({AUTHORITY_POLICY:JSON.stringify({...JSON.parse(String(Reflect.get(context.environment,"AUTHORITY_POLICY"))),version:"test-authority-v2"})});
    const newPolicyContext = fixture(changed,{paymentFetch:stripe.fetcher});
    const newPolicyBrowser = new Browser(newPolicyContext);
    for(const [name,value] of browser.cookies)newPolicyBrowser.cookies.set(name,value);
    expect(bodyOf(await newPolicyBrowser.call("GET",`/api/orders/${checkout.orderId}/authority`)).accepted).toBe(false);
  });

  it("uses a verified provider read on return and preserves unknown payable reservations after the retry window",async()=>{
    const stripe = stripeHttpFixture();
    const context = fixture(stagingEnvironment(),{paymentFetch:stripe.fetcher});
    const browser = new Browser(context);
    const checkout = await testCheckout(context,browser);
    status(checkout.response,201);
    const reservation = (await context.ledger.getCheckoutByOrder(checkout.orderId))!;
    status(await browser.call("POST","/api/checkout/return",{orderId:checkout.orderId}),409);
    stripe.paid(reservation.sessionRef!);
    status(await browser.call("POST","/api/checkout/return",{orderId:checkout.orderId}),200);
    expect((await context.ledger.getOrder(checkout.orderId))?.paymentState).toBe("paid");
    stripe.setUnknownCreate(true);
    const secondBrowser = new Browser(context);
    const unknown = await testCheckout(context,secondBrowser);
    status(unknown.response,503);
    const before = stripe.creates;
    const pending = await context.ledger.getCheckoutByOrder(unknown.orderId);
    expect(pending?.sessionRef).toBeNull();
    context.clock.now += 24*60*60_000;
    const retry = await secondBrowser.call("POST","/api/checkout",{email:unknown.email,attemptKey:unknown.attemptKey});
    status(retry,409);
    expect(stripe.creates).toBe(before);
    expect((await context.ledger.getCheckoutByOrder(unknown.orderId))?.capacityReleasedAt).toBeNull();
    expect((await context.ledger.getOrder(unknown.orderId))?.paymentRef).toBeNull();
  });

  it("keeps staging disabled without isolation approval and rejects a provider price mismatch before checkout",async()=>{
    const stripe = stripeHttpFixture();
    const blocked = fixture(stagingEnvironment({STAGING_APPROVALS:JSON.stringify({testAccount:true})}),{paymentFetch:stripe.fetcher});
    const response = await testCheckout(blocked,new Browser(blocked));
    status(response.response,503); expect(stripe.creates).toBe(0);
    const mismatch = fixture(stagingEnvironment({OFFER_AMOUNT_MINOR:"1000"}),{paymentFetch:stripe.fetcher});
    status((await testCheckout(mismatch,new Browser(mismatch))).response,503); expect(stripe.creates).toBe(0);
  });

  it("requires the recorded actor, current policy and deletion generation for child data",async()=>{
    const context = fixture();const browser = new Browser(context);const bought=await purchase(browser);
    const authority = bodyOf(await browser.call("GET",`/api/orders/${bought.orderId}/authority`));
    status(await browser.call("POST",`/api/orders/${bought.orderId}/authority`,{policyVersion:(authority.policy as {version:string}).version,confirmed:true}),200);
    const session = bodyOf(await browser.call("GET","/api/session")).principal as import("../../src/identity/types").IdentityPrincipal;
    const services=createAdultServices(env,context.overrides);const order=(await context.ledger.getOrder(bought.orderId))!;
    const evidence=await services.authority.current(order,session,services.authorityPolicy!);
    expect(evidence).not.toBeNull();
    await env.ORDER_DB.prepare("UPDATE orders SET deletion_generation=deletion_generation+1 WHERE id=?").bind(bought.orderId).run();
    expect(await services.authority.current(order,session,services.authorityPolicy!)).toBeNull();
    await expect(context.ledger.saveDraft({orderId:bought.orderId,expectedVersion:0,payload:{children:[{displayName:"Synthetic Cedar"}]},authorityRef:evidence!,now:context.clock.now})).rejects.toThrow();
  });

  it("restricts private export and deletion requests to a mailbox-verified purchaser",async()=>{
    const deletionRequests: string[]=[];
    const context=fixture(env,{async requestContentDeletion({orderId}){deletionRequests.push(orderId);return {status:"pending",deletionId:"synthetic-request"};}});
    const browser=new Browser(context);const bought=await purchase(browser);
    await draftAndSubmit(browser,bought.orderId);
    status(await browser.call("POST","/api/account/rights",{kind:"export",orderId:bought.orderId}),403);
    await mailboxLogin(browser,bought.email);
    const exported=await browser.call("POST","/api/account/rights",{kind:"export",orderId:bought.orderId});
    status(exported,200);
    expect(exported.response.headers.get("content-disposition")).toBe('attachment; filename="family-package-data.json"');
    expect(exported.response.headers.get("cache-control")).toContain("no-store");
    expect(JSON.stringify(bodyOf(exported))).toContain("Synthetic Juniper");
    expect(JSON.stringify(bodyOf(exported))).not.toMatch(/token_hash|csrf_hash|code_hash|payment_ref|return_nonce_hash/);
    const denied=await browser.call("POST","/api/account/rights",{kind:"delete_content",orderId:crypto.randomUUID()});
    status(denied,404);expect(deletionRequests).toEqual([]);
    status(await browser.call("POST","/api/account/rights",{kind:"delete_content",orderId:bought.orderId}),202);
    expect(deletionRequests).toEqual([bought.orderId]);
    expect(await context.ledger.getRefund(bought.orderId)).toBeNull();
  });

  it("persists verified expiry, refund and dispute inbox evidence without assuming a credit occurred",async()=>{
    const stripe=stripeHttpFixture();const context=fixture(stagingEnvironment(),{paymentFetch:stripe.fetcher});
    const browser=new Browser(context);const expired=await testCheckout(context,browser);status(expired.response,201);
    const old=(await context.ledger.getCheckoutByOrder(expired.orderId))!;stripe.expire(old.sessionRef!);
    const postEvent=async(type:string,reference:string)=>{
      const id=`evt_${crypto.randomUUID().replace(/-/g,"_")}`;
      const raw=JSON.stringify({id,object:"event",livemode:false,api_version:STRIPE_API_VERSION,created:Math.floor(context.clock.now/1000),type,data:{object:{id:reference}}});
      const signature=await signFixtureWebhook(raw,"whsec_fixture",context.clock.now);
      const result=await browser.call("POST","/api/webhooks/stripe",undefined,{origin:null,raw,headers:{"stripe-signature":signature}});
      return {id,result};
    };
    const expiry=await postEvent("checkout.session.expired",old.sessionRef!);status(expiry.result,200);
    expect((await context.ledger.getCheckoutByOrder(expired.orderId))?.status).toBe("expired");
    expect(await env.ORDER_DB.prepare("SELECT outcome FROM event_inbox WHERE event_id=?").bind(expiry.id).first("outcome")).toBe("applied");
    const paid=await testCheckout(context,browser);status(paid.response,201);
    const reservation=(await context.ledger.getCheckoutByOrder(paid.orderId))!;stripe.paid(reservation.sessionRef!);
    status(await browser.call("POST","/api/checkout/return",{orderId:paid.orderId}),200);
    const order=(await context.ledger.getOrder(paid.orderId))!;
    stripe.sessions.set("re_fixture_hint",{id:"re_fixture_hint",object:"refund",payment_intent:order.paymentRef,currency:"usd",amount:999,status:"pending"});
    const refund=await postEvent("refund.updated","re_fixture_hint");status(refund.result,200);
    stripe.sessions.set("du_fixture_hint",{id:"du_fixture_hint",object:"dispute",payment_intent:order.paymentRef,currency:"usd",livemode:false,status:"needs_response"});
    const dispute=await postEvent("charge.dispute.updated","du_fixture_hint");status(dispute.result,200);
    for(const [id,kind] of [[refund.id,"refund_hint"],[dispute.id,"dispute_hint"]]) {
      expect(await env.ORDER_DB.prepare("SELECT kind,outcome FROM event_inbox WHERE event_id=?").bind(id).first()).toEqual({kind,outcome:"received"});
    }
    expect((await context.ledger.getOrder(paid.orderId))?.creditedMinor).toBe(0);
    expect(await context.ledger.getRefund(paid.orderId)).toBeNull();
  });

  it("enforces shared checkout limits before another identity or capacity record is created",async()=>{
    const stripe=stripeHttpFixture();
    const context=fixture(stagingEnvironment({CHECKOUT_POLICY:JSON.stringify({windowMs:60_000,perClient:1,global:1_000})}),{paymentFetch:stripe.fetcher});
    context.clock.now+=60_000;
    await context.ledger.configureAdmission({maxOpenOrders:100,maxReservedCostMicros:100_000_000,salesPaused:false},context.clock.now);
    const browser=new Browser(context);const ingress="192.0.2.42";
    const first=await browser.call("POST","/api/checkout",{email:`${crypto.randomUUID()}@example.invalid`,attemptKey:crypto.randomUUID()},{headers:{"cf-connecting-ip":ingress}});
    status(first,201);
    const before=await env.ORDER_DB.prepare("SELECT COUNT(*) AS n FROM identity_principals").first("n");
    const secondAttempt=crypto.randomUUID();
    const second=await browser.call("POST","/api/checkout",{email:`${crypto.randomUUID()}@example.invalid`,attemptKey:secondAttempt},{headers:{"cf-connecting-ip":ingress}});
    status(second,429);
    expect(stripe.creates).toBe(1);
    expect(await env.ORDER_DB.prepare("SELECT COUNT(*) AS n FROM identity_principals").first("n")).toBe(before);
    expect(await context.ledger.getCheckoutByAttempt(secondAttempt)).toBeNull();
    const keys=await env.ORDER_DB.prepare("SELECT bucket_key FROM identity_rate_limits").all<{bucket_key:string}>();
    expect(JSON.stringify(keys.results)).not.toContain(ingress);
  });


  it("executes durable customer erasure while preserving unfinished entitlement and avoiding a self-caused late refund",async()=>{
    const context=fixture(env,{async requestContentDeletion({orderId}) {
      const order=await context.ledger.getOrder(orderId);
      return createOperationsService(env,()=>context.clock.now).requestDeletion({orderId,scope:order?.latestRevisionId?"content":"draft"});
    }});
    const browser=new Browser(context);const unfinished=await purchase(browser);
    status(await browser.call("PATCH",`/api/orders/${unfinished.orderId}/draft`,{expectedVersion:0,authorityConfirmed:true,children:[{displayName:"Synthetic Elm"}]}),200);
    await mailboxLogin(browser,unfinished.email);
    const erased=await browser.call("POST","/api/account/rights",{kind:"delete_content",orderId:unfinished.orderId});status(erased,202);
    const deletionId=String(bodyOf(erased).deletionId);
    expect(await env.PACKAGE_ASSETS.head(`deletion-intents/${deletionId}.json`)).not.toBeNull();
    expect((await createOperationsService(env,()=>context.clock.now).processDeletion(deletionId)).status).toBe("completed");
    const cleared=(await context.ledger.getDraft(unfinished.orderId))!;
    expect(cleared.payload).toBeNull();
    expect((await context.ledger.getOrder(unfinished.orderId))?.paymentState).toBe("paid");
    expect((await context.ledger.getOrder(unfinished.orderId))?.contentState).toBe("active");
    status(await browser.call("PATCH",`/api/orders/${unfinished.orderId}/draft`,{expectedVersion:cleared.version,authorityConfirmed:true,children:[{displayName:"Synthetic Willow"}]}),200);
    expect(await context.ledger.getRefund(unfinished.orderId)).toBeNull();
    const active=await purchase(browser);const revisionId=await draftAndSubmit(browser,active.orderId);
    const revision=(await context.ledger.getRevision(revisionId))!;
    await mailboxLogin(browser,active.email);
    const cancelled=await browser.call("POST","/api/account/rights",{kind:"delete_content",orderId:active.orderId});status(cancelled,202);
    expect((await context.ledger.getRevision(revisionId))?.status).toBe("cancelled");
    expect((await createOperationsService(env,()=>context.clock.now).processDeletion(String(bodyOf(cancelled).deletionId))).status).toBe("completed");
    context.clock.now=revision.deadlineAt+1;
    await context.ledger.ensureDeadlineRefund({orderId:active.orderId,now:context.clock.now});
    expect(await context.ledger.getRefund(active.orderId)).toBeNull();
    expect((await context.ledger.getOrder(active.orderId))?.contentState).toBe("deleted");
  });

});
