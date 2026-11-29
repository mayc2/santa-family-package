import { env } from "cloudflare:workers";
import { applyD1Migrations } from "cloudflare:test";
import { beforeAll, describe, expect, inject, it } from "vitest";
import {
  IdentityService, SYNTHETIC_IDENTITY_POLICY, canAccessOrder, verifyOperatorPrincipal,
  type IdentityEvent, type IdentityOptions, type IdentityPolicy, type MutationCredentials,
  type OtpMailTransport, type SessionGrant,
} from "../../src/identity/index";

declare module "cloudflare:workers" {
  interface ProvidedEnv { ORDER_DB: D1Database }
}

const ADULT_ORIGIN = "https://adult.example.invalid";
const VIEWER_ORIGIN = "https://santa.example.invalid";
const START = Date.UTC(2026, 10, 28, 12);
type Mail = Parameters<OtpMailTransport["sendOtp"]>[0];

beforeAll(async () => {
  await applyD1Migrations(env.ORDER_DB, inject("migrations"));
});

function requireValue<T>(value: T | null | undefined): T {
  if (value === null || value === undefined) throw new Error("Synthetic identity fixture was not created");
  return value;
}

function mutation(grant: SessionGrant): MutationCredentials {
  return { token: grant.token, csrfToken: grant.csrfToken, origin: ADULT_ORIGIN, method: "POST", audience: "adult" };
}

function fixture(policy: Partial<IdentityPolicy> = {}) {
  const clock = { now: START };
  const mail: Mail[] = [];
  const events: IdentityEvent[] = [];
  const pepper = [...crypto.getRandomValues(new Uint8Array(32))].map(byte => byte.toString(16).padStart(2, "0")).join("");
  const options: IdentityOptions = {
    db: env.ORDER_DB, pepper, mode: "synthetic", origins: { adult: ADULT_ORIGIN, viewer: VIEWER_ORIGIN },
    policy: { ...SYNTHETIC_IDENTITY_POLICY, ...policy }, clock: () => clock.now,
    mail: { mode: "synthetic", async sendOtp(message) { mail.push(message); } },
    async otpEligibility(buyerRef) {
      return Boolean(await env.ORDER_DB.prepare("SELECT id FROM orders WHERE buyer_ref = ? AND payment_state = 'paid' LIMIT 1").bind(buyerRef).first());
    },
    async orderOwnership(orderId, buyerRef) {
      return Boolean(await env.ORDER_DB.prepare("SELECT id FROM orders WHERE id = ? AND buyer_ref = ?").bind(orderId, buyerRef).first());
    },
    telemetry(event) { events.push(event); },
  };
  const identity = new IdentityService(options);
  return { clock, mail, events, options, identity };
}

type Fixture = ReturnType<typeof fixture>;

async function seedOrder(buyerRef: string, paid = true) {
  const id = crypto.randomUUID();
  await env.ORDER_DB.prepare(`INSERT INTO orders
    (id, buyer_ref, amount_minor, currency, policy_json, payment_state, payment_ref, paid_at, created_at, updated_at)
    VALUES (?, ?, 999, 'USD', '{}', ?, ?, ?, ?, ?)`)
    .bind(id, buyerRef, paid ? "paid" : "pending", paid ? crypto.randomUUID() : null, paid ? START : null, START, START).run();
  return { id, buyerRef };
}

async function seedBuyer(context: Fixture) {
  const email = `${crypto.randomUUID()}@example.invalid`;
  const buyerRef = requireValue(await context.identity.resolveBuyerRef(email));
  const order = await seedOrder(buyerRef);
  return { email, buyerRef, order };
}

async function request(context: Fixture, email: string, clientKey = "synthetic-browser") {
  return context.identity.requestOtp({ email, clientKey, origin: ADULT_ORIGIN, method: "POST" });
}

async function verify(context: Fixture, message: Mail, code = message.code, clientKey = "synthetic-browser") {
  return context.identity.verifyOtp({ challengeId: message.challengeId, code, clientKey, origin: ADULT_ORIGIN, method: "POST" });
}

async function login(context: Fixture, email: string) {
  const requested = await request(context, email);
  const message = requireValue(context.mail.find(item => item.challengeId === requested.challengeId));
  return requireValue(await verify(context, message));
}

async function claimCheckout(orderId: string) {
  const claimToken = crypto.randomUUID();
  await env.ORDER_DB.prepare(`INSERT INTO checkout_reservations
    (attempt_key, order_id, session_ref, return_nonce_hash, return_claim_token, return_claimed_at,
      reserved_cost_micros, status, created_at, updated_at)
    VALUES (?, ?, ?, ?, ?, ?, 1000, 'paid', ?, ?)`)
    .bind(crypto.randomUUID(), orderId, crypto.randomUUID(), "synthetic-verified-nonce-hash", claimToken, START, START, START).run();
  return claimToken;
}

describe("D1 OTP and authenticated sessions", () => {
  it("returns the same public shape for eligible and unknown addresses; secrets go only to the mail transport", async () => {
    const context = fixture();
    const buyer = await seedBuyer(context);
    const eligible = await request(context, buyer.email);
    const unknown = await request(context, `unknown-${crypto.randomUUID()}@example.invalid`);
    expect(Object.keys(eligible).sort()).toEqual(Object.keys(unknown).sort());
    expect(eligible.status).toBe("accepted");
    expect(unknown.status).toBe("accepted");
    expect(eligible.expiresAt).toBe(unknown.expiresAt);
    expect(eligible).not.toHaveProperty("code");
    expect(context.mail).toHaveLength(1);
    const sent = requireValue(context.mail[0]);
    const stored = requireValue(await env.ORDER_DB.prepare("SELECT code_hash, subject_hash FROM identity_otp_challenges WHERE id = ?").bind(sent.challengeId).first<{ code_hash: string; subject_hash: string }>());
    expect(stored.code_hash).toMatch(/^[0-9a-f]{64}$/);
    expect(stored.code_hash).not.toBe(sent.code);
    expect(stored.subject_hash).not.toBe(buyer.email);
    expect(JSON.stringify(context.events)).not.toContain(buyer.email);
    expect(context.events.every(event => Object.keys(event).length === 2)).toBe(true);
  });

  it("does not send OTPs for an unpaid identity or a hostile-origin request", async () => {
    const context = fixture();
    const email = `unpaid-${crypto.randomUUID()}@example.invalid`;
    await context.identity.resolveBuyerRef(email);
    await request(context, email);
    const paid = await seedBuyer(context);
    await context.identity.requestOtp({ email: paid.email, clientKey: "fixture", origin: "https://hostile.invalid", method: "POST" });
    expect(context.mail).toHaveLength(0);
  });

  it("atomically consumes one OTP once across competing service instances", async () => {
    const context = fixture();
    const buyer = await seedBuyer(context);
    await request(context, buyer.email);
    const sent = requireValue(context.mail[0]);
    const attempts = await Promise.all(Array.from({ length: 8 }, (_, index) =>
      new IdentityService(context.options).verifyOtp({ challengeId: sent.challengeId, code: sent.code,
        clientKey: `parallel-${index}`, origin: ADULT_ORIGIN, method: "POST" })));
    expect(attempts.filter(Boolean)).toHaveLength(1);
    const grant = requireValue(attempts.find(Boolean));
    expect(grant.principal.role).toBe("purchaser");
    expect(await env.ORDER_DB.prepare("SELECT COUNT(*) AS n FROM identity_sessions WHERE buyer_ref = ?").bind(buyer.buyerRef).first("n")).toBe(1);
    expect(await verify(context, sent)).toBeNull();
    const stored = requireValue(await env.ORDER_DB.prepare("SELECT token_hash, csrf_hash FROM identity_sessions WHERE id = ?").bind(grant.principal.sessionId).first<{ token_hash: string; csrf_hash: string }>());
    expect(stored.token_hash).not.toBe(grant.token);
    expect(stored.csrf_hash).not.toBe(grant.csrfToken);
  });

  it("expires an OTP exactly at its deadline", async () => {
    const context = fixture();
    const buyer = await seedBuyer(context);
    await request(context, buyer.email);
    const sent = requireValue(context.mail[0]);
    context.clock.now = sent.expiresAt;
    expect(await verify(context, sent)).toBeNull();
  });

  it("bounds concurrent wrong attempts before allowing a correct code", async () => {
    const context = fixture({ otpMaxAttempts: 3 });
    const buyer = await seedBuyer(context);
    await request(context, buyer.email);
    const sent = requireValue(context.mail[0]);
    const wrong = sent.code === "00000000" ? "11111111" : "00000000";
    await Promise.all(Array.from({ length: 8 }, () => verify(context, sent, wrong)));
    expect(await env.ORDER_DB.prepare("SELECT attempts FROM identity_otp_challenges WHERE id = ?").bind(sent.challengeId).first("attempts")).toBe(3);
    expect(await verify(context, sent)).toBeNull();
  });

  it("does not reset the shared identity verification budget when another code is requested", async () => {
    const context = fixture({ verifiesPerIdentity: 2 });
    const buyer = await seedBuyer(context);
    await request(context, buyer.email);
    await request(context, buyer.email);
    const first = requireValue(context.mail[0]);
    const second = requireValue(context.mail[1]);
    const wrongFirst = first.code === "00000000" ? "11111111" : "00000000";
    const wrongSecond = second.code === "00000000" ? "11111111" : "00000000";
    expect(await verify(context, first, wrongFirst, "one-client")).toBeNull();
    expect(await verify(context, second, wrongSecond, "another-client")).toBeNull();
    expect(await verify(context, second, second.code, "third-client")).toBeNull();
  });

  it("enforces shared request limits across concurrent service instances", async () => {
    const context = fixture({ requestsPerIdentity: 2 });
    const buyer = await seedBuyer(context);
    const results = await Promise.all(Array.from({ length: 10 }, (_, index) =>
      new IdentityService(context.options).requestOtp({ email: buyer.email, clientKey: `client-${index}`, origin: ADULT_ORIGIN, method: "POST" })));
    expect(results.every(result => result.status === "accepted")).toBe(true);
    expect(context.mail).toHaveLength(2);
  });

  it("enforces client and global request limits independently of identity", async () => {
    const clientLimited = fixture({ requestsPerClient: 1 });
    const left = await seedBuyer(clientLimited);
    const right = await seedBuyer(clientLimited);
    await Promise.all([request(clientLimited, left.email), request(clientLimited, right.email)]);
    expect(clientLimited.mail).toHaveLength(1);
    const globalLimited = fixture({ requestsGlobal: 1 });
    const first = await seedBuyer(globalLimited);
    const second = await seedBuyer(globalLimited);
    await Promise.all([request(globalLimited, first.email, "client-a"), request(globalLimited, second.email, "client-b")]);
    expect(globalLimited.mail).toHaveLength(1);
  });

  it("requires a matching session CSRF token, exact Origin, and an unsafe method", async () => {
    const context = fixture();
    const buyer = await seedBuyer(context);
    const other = await seedBuyer(context);
    const grant = await login(context, buyer.email);
    const otherGrant = await login(context, other.email);
    const credentials = mutation(grant);
    expect((await context.identity.authorizeMutation(credentials))?.role).toBe("purchaser");
    for (const altered of [
      { ...credentials, origin: null },
      { ...credentials, origin: "https://adult.example.invalid.hostile.invalid" },
      { ...credentials, csrfToken: null },
      { ...credentials, csrfToken: otherGrant.csrfToken },
      { ...credentials, method: "GET" },
      { ...credentials, audience: "viewer" as const },
    ]) expect(await context.identity.authorizeMutation(altered)).toBeNull();
    expect(canAccessOrder(grant.principal, other.order, "read")).toBe(false);
    expect(await context.identity.authenticateSession({ token: buyer.order.id, audience: "adult" })).toBeNull();
  });

  it("expires idle sessions at the boundary and does not extend absolute expiry", async () => {
    const idle = fixture({ sessionIdleMs: 100, sessionAbsoluteMs: 1_000 });
    const buyer = await seedBuyer(idle);
    const grant = await login(idle, buyer.email);
    idle.clock.now += 100;
    expect(await idle.identity.authenticateSession({ token: grant.token, audience: "adult" })).toBeNull();
    const absolute = fixture({ sessionIdleMs: 2_000, sessionAbsoluteMs: 1_000 });
    const another = await seedBuyer(absolute);
    const session = await login(absolute, another.email);
    absolute.clock.now += 999;
    expect(await absolute.identity.authenticateSession({ token: session.token, audience: "adult" })).not.toBeNull();
    absolute.clock.now += 1;
    expect(await absolute.identity.authenticateSession({ token: session.token, audience: "adult" })).toBeNull();
  });

  it("keeps identity results when the injected telemetry sink throws", async () => {
    const context = fixture();
    const options = { ...context.options, telemetry() { throw new Error("synthetic-sensitive-exception"); } };
    const identity = new IdentityService(options);
    const buyer = await seedBuyer(context);
    const requested = await identity.requestOtp({ email: buyer.email, clientKey: "fixture", origin: ADULT_ORIGIN, method: "POST" });
    const sent = requireValue(context.mail.find(item => item.challengeId === requested.challengeId));
    expect(await identity.verifyOtp({ challengeId: sent.challengeId, code: sent.code, clientKey: "fixture", origin: ADULT_ORIGIN, method: "POST" })).not.toBeNull();
  });
});

describe("checkout, helper, and viewer scopes", () => {
  it("requires persisted payment/nonce evidence and grants only the newly purchased order", async () => {
    const context = fixture();
    const buyer = await seedBuyer(context);
    const newer = await seedOrder(buyer.buyerRef);
    expect(await context.identity.mintCheckoutSession({ orderId: newer.id, buyerRef: buyer.buyerRef, claimToken: "not-claimed" })).toBeNull();
    const claimToken = await claimCheckout(newer.id);
    const grants = await Promise.all(Array.from({ length: 3 }, () => context.identity.mintCheckoutSession({ orderId: newer.id, buyerRef: buyer.buyerRef, claimToken })));
    expect(grants.every(Boolean)).toBe(true);
    const grant = requireValue(grants[0]);
    expect(new Set(grants.map(value => value?.token)).size).toBe(1);
    expect(new Set(grants.map(value => value?.principal.sessionId)).size).toBe(1);
    expect(grant.principal.role).toBe("checkout");
    expect(grant.principal).not.toHaveProperty("buyerRef");
    expect(canAccessOrder(grant.principal, newer, "personalize")).toBe(true);
    expect(canAccessOrder(grant.principal, buyer.order, "read")).toBe(false);
    expect(canAccessOrder(grant.principal, newer, "refund")).toBe(false);
    expect(await context.identity.createCapability({ ...mutation(grant), orderId: buyer.order.id, purpose: "helper" })).toBeNull();
    expect(await context.identity.createCapability({ ...mutation(grant), orderId: newer.id, purpose: "helper" })).not.toBeNull();
    const unpaid = await seedOrder(buyer.buyerRef, false);
    const untrustedClaim = await claimCheckout(unpaid.id);
    expect(await context.identity.mintCheckoutSession({ orderId: unpaid.id, buyerRef: buyer.buyerRef, claimToken: untrustedClaim })).toBeNull();
  });

  it("keeps invitation previews read-only and resolves a concurrent helper claim once", async () => {
    const context = fixture();
    const buyer = await seedBuyer(context);
    const purchaser = await login(context, buyer.email);
    const capability = requireValue(await context.identity.createCapability({ ...mutation(purchaser), orderId: buyer.order.id, purpose: "helper" }));
    const before = await env.ORDER_DB.prepare("SELECT COUNT(*) AS n FROM identity_sessions WHERE buyer_ref = ?").bind(buyer.buyerRef).first("n");
    expect(await context.identity.inspectCapability(capability.token)).toEqual({ purpose: "helper", expiresAt: capability.expiresAt });
    expect(await context.identity.inspectCapability(capability.token)).not.toBeNull();
    const request = { token: capability.token, clientKey: "helper-browser", origin: ADULT_ORIGIN, method: "POST" };
    expect(await context.identity.claimHelper({ ...request, method: "GET" })).toBeNull();
    expect(await env.ORDER_DB.prepare("SELECT claimed_at FROM identity_capabilities WHERE id = ?").bind(capability.capabilityId).first("claimed_at")).toBeNull();
    expect(await env.ORDER_DB.prepare("SELECT COUNT(*) AS n FROM identity_sessions WHERE buyer_ref = ?").bind(buyer.buyerRef).first("n")).toBe(before);
    const claims = await Promise.all([context.identity.claimHelper(request), new IdentityService(context.options).claimHelper(request)]);
    expect(claims.filter(Boolean)).toHaveLength(1);
    const helper = requireValue(claims.find(Boolean));
    expect(canAccessOrder(helper.principal, buyer.order, "personalize")).toBe(true);
    expect(canAccessOrder(helper.principal, buyer.order, "view")).toBe(true);
    expect(canAccessOrder(helper.principal, buyer.order, "refund")).toBe(false);
    expect(canAccessOrder(helper.principal, buyer.order, "delegate")).toBe(false);
    expect(await context.identity.createCapability({ ...mutation(helper), orderId: buyer.order.id, purpose: "viewer" })).toBeNull();
    expect(await context.identity.revokeAllBuyerSessions(mutation(helper))).toBe(false);
  });

  it("isolates viewer sessions and revokes every derived session with the parent capability", async () => {
    const context = fixture();
    const buyer = await seedBuyer(context);
    const other = await seedBuyer(context);
    const purchaser = await login(context, buyer.email);
    const otherPurchaser = await login(context, other.email);
    const cap = requireValue(await context.identity.createCapability({ ...mutation(purchaser), orderId: buyer.order.id, purpose: "viewer" }));
    const request = { token: cap.token, clientKey: "viewer-browser", origin: VIEWER_ORIGIN, method: "POST" };
    expect(await context.identity.claimHelper({ ...request, origin: ADULT_ORIGIN })).toBeNull();
    const viewer = requireValue(await context.identity.redeemViewer(request));
    const anotherViewer = requireValue(await context.identity.redeemViewer(request));
    expect(await context.identity.authenticateSession({ token: viewer.token, audience: "adult" })).toBeNull();
    expect(await context.identity.authenticateSession({ token: viewer.token, audience: "viewer" })).not.toBeNull();
    expect(await context.identity.authorizeMutation({ ...mutation(viewer), audience: "viewer", origin: VIEWER_ORIGIN })).toBeNull();
    expect(canAccessOrder(viewer.principal, buyer.order, "view")).toBe(true);
    expect(canAccessOrder(viewer.principal, other.order, "view")).toBe(false);
    expect(canAccessOrder(viewer.principal, buyer.order, "personalize")).toBe(false);
    expect(await context.identity.revokeCapability({ ...mutation(otherPurchaser), capabilityId: cap.capabilityId })).toBe(false);
    expect(await context.identity.revokeCapability({ ...mutation(purchaser), capabilityId: cap.capabilityId })).toBe(true);
    expect(await context.identity.authenticateSession({ token: viewer.token, audience: "viewer" })).toBeNull();
    expect(await context.identity.authenticateSession({ token: anotherViewer.token, audience: "viewer" })).toBeNull();
    expect(await context.identity.redeemViewer(request)).toBeNull();
  });

  it("enforces capability expiry and bounded viewer redemptions", async () => {
    const context = fixture({ viewerMaxRedemptions: 1 });
    const buyer = await seedBuyer(context);
    const purchaser = await login(context, buyer.email);
    const cap = requireValue(await context.identity.createCapability({ ...mutation(purchaser), orderId: buyer.order.id, purpose: "viewer", resourceExpiresAt: START + 100 }));
    const request = { token: cap.token, clientKey: "viewer", origin: VIEWER_ORIGIN, method: "POST" };
    const results = await Promise.all([context.identity.redeemViewer(request), context.identity.redeemViewer(request)]);
    expect(results.filter(Boolean)).toHaveLength(1);
    context.clock.now = cap.expiresAt;
    expect(await context.identity.inspectCapability(cap.token)).toBeNull();
    expect(await context.identity.authenticateSession({ token: requireValue(results.find(Boolean)).token, audience: "viewer" })).toBeNull();
  });

  it("invalidates sessions, capabilities and outstanding OTPs when a purchaser revokes all access", async () => {
    const context = fixture();
    const buyer = await seedBuyer(context);
    const purchaser = await login(context, buyer.email);
    const cap = requireValue(await context.identity.createCapability({ ...mutation(purchaser), orderId: buyer.order.id, purpose: "viewer" }));
    const viewer = requireValue(await context.identity.redeemViewer({ token: cap.token, clientKey: "viewer", origin: VIEWER_ORIGIN, method: "POST" }));
    await request(context, buyer.email);
    const pending = requireValue(context.mail.at(-1));
    expect(await context.identity.revokeAllBuyerSessions(mutation(purchaser))).toBe(true);
    expect(await context.identity.authenticateSession({ token: purchaser.token, audience: "adult" })).toBeNull();
    expect(await context.identity.authenticateSession({ token: viewer.token, audience: "viewer" })).toBeNull();
    expect(await verify(context, pending)).toBeNull();
    expect(await context.identity.inspectCapability(cap.token)).toBeNull();
    expect((await login(context, buyer.email)).principal.role).toBe("purchaser");
  });

  it("prunes unusable credentials without deleting paid entitlements or account mappings", async () => {
    const context = fixture();
    const buyer = await seedBuyer(context);
    const purchaser = await login(context, buyer.email);
    const cap = requireValue(await context.identity.createCapability({ ...mutation(purchaser), orderId: buyer.order.id, purpose: "viewer" }));
    const viewer = requireValue(await context.identity.redeemViewer({ token: cap.token, clientKey: "viewer", origin: VIEWER_ORIGIN, method: "POST" }));
    context.clock.now = cap.expiresAt;
    expect((await context.identity.pruneExpiredCredentials()).removed).toBeGreaterThan(0);
    expect(await env.ORDER_DB.prepare("SELECT id FROM identity_capabilities WHERE id = ?").bind(cap.capabilityId).first()).toBeNull();
    expect(await context.identity.authenticateSession({ token: viewer.token, audience: "viewer" })).toBeNull();
    expect(await env.ORDER_DB.prepare("SELECT payment_state FROM orders WHERE id = ?").bind(buyer.order.id).first("payment_state")).toBe("paid");
    expect(await context.identity.resolveBuyerRef(buyer.email)).toBe(buyer.buyerRef);
  });
});

describe("explicit provider and operator gates", () => {
  it("requires explicit production risk policy and an approved mail transport", () => {
    const context = fixture();
    const { policy: _policy, ...withoutPolicy } = context.options;
    expect(() => new IdentityService({ ...withoutPolicy, mode: "production", mail: { mode: "approved", async sendOtp() {} } })).toThrow("identity_production_configuration_required");
    expect(() => new IdentityService({ ...context.options, mode: "production" })).toThrow("identity_production_configuration_required");
  });

  it("cannot derive operator authority from a customer session or an unverified assertion", async () => {
    const policy = { mode: "synthetic" as const, issuer: "https://operator.example.invalid", audience: "operator", allowedSubjects: ["synthetic-operator"] };
    const assertion = { subject: "synthetic-operator", issuer: policy.issuer, audience: policy.audience, expiresAt: START + 1_000, mfaVerified: true };
    expect(await verifyOperatorPrincipal("opaque-customer-token", undefined, policy, START)).toBeNull();
    const verifier = { mode: "synthetic" as const, async verify() { return assertion; } };
    expect(await verifyOperatorPrincipal("synthetic-assertion", verifier, policy, START)).toEqual({ role: "operator", subject: "synthetic-operator" });
    expect(await verifyOperatorPrincipal("synthetic-assertion", verifier, { ...policy, mode: "production" }, START)).toBeNull();
    expect(await verifyOperatorPrincipal("synthetic-assertion", { ...verifier, async verify() { return { ...assertion, mfaVerified: false }; } }, policy, START)).toBeNull();
    expect(await verifyOperatorPrincipal("synthetic-assertion", verifier, { ...policy, audience: "another-audience" }, START)).toBeNull();
    expect(await verifyOperatorPrincipal("synthetic-assertion", verifier, policy, assertion.expiresAt)).toBeNull();
  });
});
