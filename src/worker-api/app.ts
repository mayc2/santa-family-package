import { canAccessOrder, type IdentityPrincipal, type MutationCredentials, type SessionGrant } from "../identity/index";
import { canonicalJson, validateChecklist } from "../domain/order-policy";
import type { ArtifactKind, CheckoutRecord, FamilyChecklist, OrderRecord, RevisionRecord } from "../domain/order-types";
import { printableFamily } from "../fulfillment/personalization";
import type { CheckoutRecord as VerifiedCheckout } from "../providers/contracts";
import {
  HttpError, boundedString, clearSessionCookie, cookieValue, errorResponse, integerField,
  jsonResponse, randomSecret, readBoundedBody, readJsonObject, requireOrigin, sessionCookie, sessionCookieName, sha256,
} from "./http";
import {
  accessExpiresAt, consumeCheckoutBudget, createAdultServices, createContactStore, serveAuthorizedAsset,
  type AdultServices, type ServiceOverrides,
} from "./services";

export interface AdultAppOverrides extends ServiceOverrides {
  readonly dispatch?: (env: AdultApiEnv, revision: RevisionRecord) => Promise<void>;
  readonly requestContentDeletion?: (input: {orderId: string}) => Promise<{status: "pending" | "completed" | "rejected"; deletionId?: string}>;
  readonly verifyDeliveryDefect?: (input: {orderId: string}) => Promise<{status: string}>;
}

const REFERENCE = /^[A-Za-z0-9][A-Za-z0-9_.:-]{0,127}$/;

function reference(value: unknown, field: string): string {
  const result = boundedString(value, field, 128);
  if (!REFERENCE.test(result)) throw new HttpError(400, "invalid_field", `Check the ${field} field.`);
  return result;
}

function exactKeys(body: Record<string, unknown>, keys: readonly string[]): void {
  if (Object.keys(body).some(key => !keys.includes(key))) throw new HttpError(400, "unexpected_field", "This request contains an unsupported field.");
}

function returnCookieName(secure: boolean): string {
  return secure ? "__Host-santa_checkout" : "santa_checkout_local";
}

function checkoutCookie(token: string, secure: boolean): string {
  return `${returnCookieName(secure)}=${token}; Path=/; HttpOnly; SameSite=Lax; Max-Age=3600${secure ? "; Secure" : ""}`;
}

function clientKey(request: Request, services: AdultServices): string {
  const value = services.config.mode === "synthetic" ? request.headers.get("x-synthetic-client") : request.headers.get("cf-connecting-ip");
  return value && value.length <= 128 && !/[\u0000-\u001f]/.test(value) ? value : "shared-unidentified-ingress";
}

function currentToken(request: Request, services: AdultServices): string | undefined {
  return cookieValue(request, sessionCookieName("adult", services.config.secureCookies));
}

function mutationCredentials(request: Request, services: AdultServices): MutationCredentials {
  return {
    token: currentToken(request, services) ?? "", csrfToken: request.headers.get("x-csrf-token"),
    origin: request.headers.get("origin"), method: request.method, audience: "adult",
  };
}

async function principal(request: Request, services: AdultServices, mutate = false): Promise<IdentityPrincipal> {
  const token = currentToken(request, services);
  if (!token) throw new HttpError(401, "authentication_required", "Sign in to access this purchase.");
  const actor = mutate
    ? await services.identity.authorizeMutation(mutationCredentials(request, services))
    : await services.identity.authenticateSession({ token, audience: "adult" });
  if (!actor) throw new HttpError(403, "access_denied", "This session cannot perform that action. Sign in again.");
  return actor;
}

function sessionResponse(grant: SessionGrant, services: AdultServices, orderId?: string): Response {
  return jsonResponse({ principal: grant.principal, csrfToken: grant.csrfToken, ...(orderId ? { orderId } : {}) }, 200, {
    "Set-Cookie": sessionCookie("adult", grant.token, (grant.expiresAt - services.now()) / 1_000, services.config.secureCookies),
  });
}

function revisionView(revision: RevisionRecord | null) {
  return revision ? { id: revision.id, status: revision.status, submittedAt: revision.submittedAt, deadlineAt: revision.deadlineAt, readyAt: revision.readyAt } : null;
}

function orderView(order: OrderRecord, actor: IdentityPrincipal) {
  return {
    id: order.id, paymentState: order.paymentState, personalizationState: order.personalizationState,
    fulfillmentState: order.fulfillmentState, activeRevisionId: order.activeRevisionId,
    correctionsUsed: order.correctionsUsed, maxCorrections: order.policy.maxCorrections,
    maxChildren: order.policy.maxChildren, accessExpiresAt: accessExpiresAt(order),
    ...(actor.role === "purchaser" ? { refundState: order.refundState, amountMinor: order.amountMinor, currency: order.currency } : {}),
  };
}

async function ownedOrder(request: Request, services: AdultServices, orderId: string, action: Parameters<typeof canAccessOrder>[2], mutate: boolean) {
  const actor = await principal(request, services, mutate);
  const order = await services.ledger.getOrder(orderId);
  if (!order || !canAccessOrder(actor, order, action)) throw new HttpError(404, "order_not_found", "This purchase was not found.");
  return { actor, order };
}

async function requireCheckoutCookie(request: Request, services: AdultServices, env: AdultApiEnv, orderId: string) {
  const nonce = cookieValue(request, returnCookieName(services.config.secureCookies));
  if (!nonce) throw new HttpError(403, "checkout_return_denied", "Return to this purchase from the browser used at checkout, or sign in by email.");
  const nonceHash = await sha256(nonce);
  const checkout = await services.ledger.getCheckoutByOrder(orderId);
  const order = await services.ledger.getOrder(orderId);
  if (!checkout || !order) throw new HttpError(404, "checkout_not_found", "This checkout was not found.");
  // The hashed, high-entropy nonce is compared by the authoritative database predicate.
  const match = await env.ORDER_DB.withSession("first-primary").prepare("SELECT order_id FROM checkout_reservations WHERE order_id = ? AND return_nonce_hash = ?").bind(orderId, nonceHash).first();
  if (!match) throw new HttpError(403, "checkout_return_denied", "Return to this purchase from the original browser, or sign in by email.");
  return { nonce, nonceHash, checkout, order };
}

interface FixturePaymentReceipt {
  readonly version: 1;
  readonly orderId: string;
  readonly attemptKey: string;
  readonly sessionRef: string;
  readonly paymentRef: string;
  readonly amountMinor: number;
  readonly currency: string;
  readonly paidAt: number;
  readonly eventId: string;
  readonly eventHash: string;
}

async function fixturePaymentReceipt(env: AdultApiEnv, services: AdultServices, checkout: CheckoutRecord, order: OrderRecord): Promise<FixturePaymentReceipt> {
  const key = `provider-fixtures/payments/${order.id}.json`;
  const read = async (): Promise<FixturePaymentReceipt | null> => {
    const object = await env.PACKAGE_ASSETS.get(key);
    if (!object) return null;
    if (object.size > 4_000) throw new HttpError(503, "fixture_payment_conflict", "The simulated payment needs reconciliation.");
    const value: unknown = JSON.parse(await object.text());
    if (!value || typeof value !== "object") throw new HttpError(503, "fixture_payment_conflict", "The simulated payment needs reconciliation.");
    const record = value as FixturePaymentReceipt;
    if (record.version !== 1 || record.orderId !== order.id || record.attemptKey !== checkout.attemptKey
      || record.sessionRef !== checkout.sessionRef || record.paymentRef !== `fixture-payment-${order.id}`
      || record.amountMinor !== order.amountMinor || record.currency !== order.currency
      || !Number.isSafeInteger(record.paidAt) || record.paidAt < order.createdAt || record.paidAt > services.now()
      || record.eventId !== `fixture-paid-${order.id}` || !/^[a-f0-9]{64}$/.test(record.eventHash)) {
      throw new HttpError(503, "fixture_payment_conflict", "The simulated payment needs reconciliation.");
    }
    const event = { orderId: record.orderId, attemptKey: record.attemptKey, sessionRef: record.sessionRef,
      amountMinor: record.amountMinor, currency: record.currency, paymentRef: record.paymentRef, paidAt: record.paidAt };
    if (await sha256(canonicalJson(event)) !== record.eventHash) throw new HttpError(503, "fixture_payment_conflict", "The simulated payment needs reconciliation.");
    return record;
  };
  const existing = await read();
  if (existing) return existing;
  if (!checkout.sessionRef) throw new HttpError(409, "checkout_incomplete", "This checkout is not ready.");
  const event = { orderId: order.id, attemptKey: checkout.attemptKey, sessionRef: checkout.sessionRef,
    amountMinor: order.amountMinor, currency: order.currency, paymentRef: `fixture-payment-${order.id}`,
    paidAt: order.paidAt ?? services.now() };
  const receipt: FixturePaymentReceipt = { version: 1, ...event, eventId: `fixture-paid-${order.id}`, eventHash: await sha256(canonicalJson(event)) };
  const written = await env.PACKAGE_ASSETS.put(key, JSON.stringify(receipt), {
    onlyIf: { etagDoesNotMatch: "*" }, httpMetadata: { contentType: "application/json", cacheControl: "private, no-store" },
  });
  if (written) return receipt;
  const winner = await read();
  if (!winner) throw new HttpError(503, "fixture_payment_conflict", "The simulated payment needs reconciliation.");
  return winner;
}

/** Only provider-verified snapshots enter this function; browser payment flags are never accepted. */
async function acceptVerifiedCheckout(
  services: AdultServices, checkout: VerifiedCheckout,
  event?: {id: string; hash: string; occurredAt?: number},
): Promise<OrderRecord> {
  if (!checkout.attemptId) throw new HttpError(409, "payment_conflict", "The payment requires reconciliation.");
  const reservation = await services.ledger.getCheckoutByAttempt(checkout.attemptId);
  const order = reservation ? await services.ledger.getOrder(reservation.orderId) : null;
  if (!reservation || !order || (reservation.sessionRef !== null && reservation.sessionRef !== checkout.reference)
    || order.amountMinor !== checkout.amountMinor || order.currency !== checkout.currency.toUpperCase()
    || checkout.offerVersion !== order.policy.version) {
    throw new HttpError(409, "payment_conflict", "The payment requires reconciliation.");
  }
  const now = services.now();
  if (checkout.state === "paid" && checkout.paymentReference) {
    const payment = await services.ledger.recordVerifiedPayment({ provider: "stripe", eventId: event?.id ?? `reconcile:${checkout.reference}`,
      eventHash: event?.hash ?? await sha256(canonicalJson(checkout)), attemptKey: reservation.attemptKey, sessionRef: checkout.reference,
      paymentRef: checkout.paymentReference, amountMinor: checkout.amountMinor, currency: checkout.currency.toUpperCase(),
      // Provider event timestamps have second precision. Receipt is already independently verified.
      paidAt: Math.max(order.createdAt, Math.min(event?.occurredAt ?? now, now)), observedAt: now });
    if (payment.status === "rejected") throw new HttpError(409, "payment_conflict", "The payment requires reconciliation.");
    return payment.value;
  }
  const attached = await services.ledger.attachCheckoutSession({ attemptKey: reservation.attemptKey, sessionRef: checkout.reference, now });
  if (attached.status === "rejected") throw new HttpError(409, "checkout_conflict", "The checkout requires reconciliation.");
  if (checkout.state === "expired") {
    const closure = await services.ledger.recordVerifiedCheckoutClosure({attemptKey: reservation.attemptKey, sessionRef: checkout.reference, status: "expired", now});
    if (closure.status === "rejected") throw new HttpError(409, "checkout_conflict", "The checkout requires reconciliation.");
  }
  return order;
}

function configuredRecipe(env: AdultApiEnv, services: AdultServices): string {
  if (services.config.mode === "synthetic") return "synthetic-family-v1";
  const version: unknown = Reflect.get(env, "GENERATION_RECIPE_VERSION");
  if (typeof version !== "string" || !REFERENCE.test(version)) throw new HttpError(503, "recipe_configuration_required", "Personalization is not configured yet.");
  return version;
}

/** No route accepts a raw session role, buyer reference, provider price, or refund verdict. */
export async function handleAdultRequest(request: Request, env: AdultApiEnv, ctx: ExecutionContext, overrides: AdultAppOverrides = {}): Promise<Response> {
  try {
    const services = createAdultServices(env, overrides);
    const path = new URL(request.url).pathname;
    const method = request.method;
    if (path === "/api/webhooks/stripe" && method === "POST") {
      if (services.config.mode === "synthetic") throw new HttpError(404, "not_found", "This route was not found.");
      // Webhooks use provider signatures, never browser cookies or Origin as proof.
      const raw = await readBoundedBody(request, 262_144);
      const signature = request.headers.get("stripe-signature");
      if (!signature || signature.length > 2_048) throw new HttpError(400, "webhook_unverified", "The event could not be verified.");
      const event = await services.payment().verifyWebhook(raw, signature, services.now());
      if (!event) throw new HttpError(400, "webhook_unverified", "The event could not be verified.");
      const eventHash = await sha256(raw);
      if (event.kind === "checkout.paid" || event.kind === "checkout.expired") {
        if (!event.checkout) throw new HttpError(400, "webhook_unverified", "The event could not be verified.");
        if (event.kind === "checkout.expired") {
          const reservation = event.checkout.attemptId ? await services.ledger.getCheckoutByAttempt(event.checkout.attemptId) : null;
          if (!reservation) throw new HttpError(409,"payment_reconciliation_required","The checkout requires reconciliation.");
          await env.ORDER_DB.prepare(`INSERT OR IGNORE INTO event_inbox(provider,event_id,event_hash,order_id,kind,outcome,received_at)
            VALUES ('stripe',?,?,?,'checkout_expiry','received',?)`).bind(event.id,eventHash,reservation.orderId,services.now()).run();
          const prior=await env.ORDER_DB.prepare("SELECT event_hash AS hash,order_id AS orderId,kind FROM event_inbox WHERE provider='stripe' AND event_id=?")
            .bind(event.id).first<{hash:string;orderId:string;kind:string}>();
          if(prior?.hash!==eventHash || prior.orderId!==reservation.orderId || prior.kind!=="checkout_expiry") throw new HttpError(409,"webhook_conflict","The event requires reconciliation.");
        }
        await acceptVerifiedCheckout(services, event.checkout, {id: event.id, hash: eventHash,
          ...(event.occurredAt === undefined ? {} : {occurredAt: event.occurredAt})});
        if(event.kind==="checkout.expired") await env.ORDER_DB.prepare("UPDATE event_inbox SET outcome='applied',processed_at=? WHERE provider='stripe' AND event_id=? AND event_hash=? AND kind='checkout_expiry'")
          .bind(services.now(),event.id,eventHash).run();
      } else if ((event.kind === "refund.updated" && event.refund) || (event.kind === "dispute.updated" && event.dispute)) {
        const paymentReference = event.refund?.paymentReference ?? event.dispute!.paymentReference;
        const hintKind = event.kind === "dispute.updated" ? "dispute_hint" : "refund_hint";
        const order = await env.ORDER_DB.prepare("SELECT id FROM orders WHERE payment_ref = ?").bind(paymentReference).first<{id: string}>();
        if (!order) throw new HttpError(409, "payment_reconciliation_required", "The payment requires reconciliation.");
        await env.ORDER_DB.prepare(`INSERT OR IGNORE INTO event_inbox(provider,event_id,event_hash,order_id,kind,outcome,received_at)
          VALUES ('stripe',?,?,?,?,'received',?)`).bind(event.id,eventHash,order.id,hintKind,services.now()).run();
        const recorded = await env.ORDER_DB.prepare("SELECT event_hash AS hash,order_id AS orderId,kind FROM event_inbox WHERE provider='stripe' AND event_id=?")
          .bind(event.id).first<{hash: string;orderId: string;kind: string}>();
        if (recorded?.hash !== eventHash || recorded.orderId !== order.id || recorded.kind !== hintKind) throw new HttpError(409, "webhook_conflict", "The event requires reconciliation.");
      } else throw new HttpError(400, "webhook_unverified", "The event could not be verified.");
      return jsonResponse({received: true});
    }

    if (path === "/api/config" && method === "GET") {
      const admission = await env.ORDER_DB.prepare("SELECT sales_paused AS paused FROM admission_control WHERE id = 1").first<{ paused: number }>();
      return jsonResponse({ mode: services.config.mode, offer: {
        amountMinor: services.offer.amountMinor, currency: services.offer.currency, maxChildren: services.offer.maxChildren,
        productionWindowMs: services.offer.productionWindowMs, correctionWindowMs: services.offer.correctionWindowMs,
        maxCorrections: services.offer.maxCorrections, accessWindowMs: services.offer.accessWindowMs,
      }, salesEnabled: services.checkoutEnabled && admission?.paused !== 1, childDataApproved: services.config.childDataApproved && Boolean(services.authorityPolicy),
        syntheticOnly: services.config.mode !== "production", authorityRequired: true });
    }

    if (path === "/api/session" && method === "GET") {
      const token = currentToken(request, services);
      const actor = token ? await services.identity.authenticateSession({ token, audience: "adult" }) : null;
      const csrfToken = actor && token ? await services.identity.csrfForSession({ token, audience: "adult", origin: services.config.adultOrigin }) : null;
      return jsonResponse({ principal: actor, csrfToken });
    }

    if (path === "/api/checkout" && method === "POST") {
      requireOrigin(request, services.config.adultOrigin);
      const body = await readJsonObject(request);
      exactKeys(body, ["email", "attemptKey"]);
      const email = boundedString(body.email, "email", 254);
      if (services.config.mode !== "production" && !email.trim().toLowerCase().endsWith(".invalid")) throw new HttpError(400, "synthetic_email_required", "Use a fictional .invalid email address in this local prototype.");
      const attemptKey = reference(body.attemptKey, "checkout attempt");
      if (!await consumeCheckoutBudget(env,services,clientKey(request,services))) throw new HttpError(429,"checkout_rate_limited","Please wait before starting another purchase attempt.");
      const nonce = cookieValue(request, returnCookieName(services.config.secureCookies)) ?? randomSecret();
      const nonceHash = await sha256(nonce);
      const existing = await services.ledger.getCheckoutByAttempt(attemptKey);
      const admission = await env.ORDER_DB.prepare("SELECT sales_paused AS paused FROM admission_control WHERE id = 1").first<{paused:number}>();
      if (!existing && (!services.checkoutEnabled || admission?.paused === 1)) throw new HttpError(503,"sales_paused","New purchases are temporarily paused.");
      const buyerRef = await services.identity.resolveBuyerRef(email);
      if (!buyerRef) throw new HttpError(400, "invalid_email", "Check the email address.");
      const existingOrder = existing ? await services.ledger.getOrder(existing.orderId) : null;
      const orderId = existing?.orderId ?? crypto.randomUUID();
      const now = services.now();
      if (services.config.mode === "synthetic") await env.ORDER_DB.prepare(`INSERT INTO admission_control(id, max_open_orders, max_reserved_cost_micros, sales_paused, updated_at)
        VALUES (1, 100, 100000000, 0, ?) ON CONFLICT(id) DO NOTHING`).bind(now).run();
      // Validate a real provider before creating any new reservation; no external request yet.
      const payment = services.config.mode === "synthetic" ? null : services.payment();
      const reserved = await services.ledger.reserveCheckout({ orderId, buyerRef, attemptKey, returnNonceHash: nonceHash, policy: existingOrder?.policy ?? services.offer, now });
      if (reserved.status === "rejected") throw new HttpError(409, "checkout_conflict", "This checkout cannot be started. Retry the current purchase or start a new attempt.");
      await createContactStore(env, overrides).put({ buyerRef, email });
      if (services.config.mode === "synthetic") {
        const attached = await services.ledger.attachCheckoutSession({ attemptKey, sessionRef: `fixture-checkout-${orderId}`, now });
        if (attached.status === "rejected") throw new HttpError(409, "checkout_conflict", "This checkout could not be resumed.");
        return jsonResponse({ orderId, mode: "synthetic", checkoutUrl: `${services.config.adultOrigin}/checkout/fixture?orderId=${encodeURIComponent(orderId)}` }, 201, {
          "Set-Cookie": checkoutCookie(nonce, services.config.secureCookies),
        });
      }
      const reservation = await services.ledger.getCheckoutByOrder(orderId);
      if (!reservation || !payment) throw new HttpError(503, "checkout_unavailable", "The checkout could not be opened.");
      // A lost response may already have created a payable session. Keep its capacity
      // reservation and never recreate it after the provider's idempotency window.
      if (!reservation.sessionRef && (now - reservation.createdAt >= 23 * 60 * 60_000 || reserved.value.policy.version !== services.offer.version)) {
        return jsonResponse({error: "checkout_reconciliation_required", message: "This checkout needs payment reconciliation before it can continue.", orderId}, 409,
          {"Set-Cookie": checkoutCookie(nonce, services.config.secureCookies)});
      }
      const result = reservation.sessionRef ? await payment.getCheckout(reservation.sessionRef)
        : await payment.createCheckout({attemptId: attemptKey, orderId, purchaserEmail: email.trim().toLowerCase(), idempotencyKey: `checkout:${attemptKey}`});
      if (result.status !== "accepted") {
        return jsonResponse({error: "checkout_reconciliation_required", message: "Payment checkout is temporarily unavailable. Resume this attempt before starting another purchase.", orderId}, 503,
          {"Set-Cookie": checkoutCookie(nonce, services.config.secureCookies)});
      }
      await acceptVerifiedCheckout(services, result.value);
      if (result.value.state === "expired") throw new HttpError(409, "checkout_expired", "This checkout expired. Start a new purchase attempt.");
      return jsonResponse({orderId, mode: services.config.mode, checkoutUrl: result.value.state === "paid"
        ? `${services.config.adultOrigin}/checkout/return?orderId=${encodeURIComponent(orderId)}` : result.value.url}, 201,
        {"Set-Cookie": checkoutCookie(nonce, services.config.secureCookies)});
    }

    if (path === "/api/fixtures/checkout/pay" && method === "POST") {
      requireOrigin(request, services.config.adultOrigin);
      if (services.config.mode !== "synthetic") throw new HttpError(404, "not_found", "This route was not found.");
      const body = await readJsonObject(request);
      exactKeys(body, ["orderId"]);
      const orderId = reference(body.orderId, "order");
      const { checkout, order } = await requireCheckoutCookie(request, services, env, orderId);
      if (!checkout.sessionRef) throw new HttpError(409, "checkout_incomplete", "This checkout is not ready.");
      const receipt = await fixturePaymentReceipt(env, services, checkout, order);
      const paid = await services.ledger.recordVerifiedPayment({ ...receipt, provider: "synthetic", observedAt: services.now() });
      if (paid.status === "rejected") throw new HttpError(409, "payment_conflict", "The simulated payment could not be confirmed.");
      return jsonResponse({ orderId, returnUrl: `${services.config.adultOrigin}/checkout/return?orderId=${encodeURIComponent(orderId)}` });
    }

    if (path === "/api/checkout/return" && method === "POST") {
      requireOrigin(request, services.config.adultOrigin);
      const body = await readJsonObject(request);
      exactKeys(body, ["orderId"]);
      const orderId = reference(body.orderId, "order");
      const { nonce, nonceHash, order, checkout } = await requireCheckoutCookie(request, services, env, orderId);
      if (order.paymentState !== "paid" && services.config.mode !== "synthetic") {
        if (!checkout.sessionRef) throw new HttpError(409, "payment_pending", "Payment confirmation is still pending. Try again shortly or sign in by email.");
        const verified = await services.payment().getCheckout(checkout.sessionRef);
        if (verified.status !== "accepted" || verified.value.state !== "paid") throw new HttpError(409, "payment_pending", "Payment confirmation is still pending. Try again shortly or sign in by email.");
        await acceptVerifiedCheckout(services, verified.value);
      }
      const claimToken = await sha256(canonicalJson(["checkout-return", orderId, nonce]));
      const claimed = await services.ledger.claimCheckoutReturn({ orderId, nonceHash, claimToken, now: services.now() });
      if (claimed.status === "rejected") throw new HttpError(403, "checkout_return_denied", "Payment and browser access must be confirmed before continuing.");
      const grant = await services.identity.mintCheckoutSession({ orderId, buyerRef: order.buyerRef, claimToken });
      if (!grant) throw new HttpError(403, "checkout_return_denied", "This purchase could not be opened. Sign in by email to recover access.");
      return sessionResponse(grant, services, orderId);
    }

    if (path === "/api/auth/otp/request" && method === "POST") {
      requireOrigin(request, services.config.adultOrigin);
      const body = await readJsonObject(request);
      exactKeys(body, ["email"]);
      const response = await services.identity.requestOtp({ email: boundedString(body.email, "email", 254),
        clientKey: clientKey(request, services), origin: request.headers.get("origin"), method });
      return jsonResponse(response);
    }

    if (path === "/api/auth/otp/verify" && method === "POST") {
      requireOrigin(request, services.config.adultOrigin);
      const body = await readJsonObject(request);
      exactKeys(body, ["challengeId", "code"]);
      const grant = await services.identity.verifyOtp({ challengeId: reference(body.challengeId, "verification"),
        code: boundedString(body.code, "code", 64), clientKey: clientKey(request, services), origin: request.headers.get("origin"), method });
      if (!grant) throw new HttpError(401, "code_not_accepted", "The code could not be accepted. Request another code and try again.");
      if (grant.principal.role === "purchaser") {
        try { await createContactStore(env, overrides).markMailboxVerified(grant.principal.buyerRef); }
        catch { /* Contact metadata failure cannot undo an already verified account session. */ }
      }
      return sessionResponse(grant, services);
    }

    if (path === "/api/auth/logout" && method === "POST") {
      requireOrigin(request, services.config.adultOrigin);
      await principal(request, services, true);
      if (!await services.identity.signOut(mutationCredentials(request, services))) throw new HttpError(403, "access_denied", "This session could not be changed.");
      return jsonResponse({ ok: true }, 200, { "Set-Cookie": clearSessionCookie("adult", services.config.secureCookies) });
    }

    if (path === "/api/account/orders" && method === "GET") {
      const actor = await principal(request, services);
      if (actor.role !== "purchaser") throw new HttpError(403, "account_authentication_required", "Verify the purchaser email to see account purchases.");
      const orders = await services.ledger.listOrdersForBuyer(actor.buyerRef, 50);
      return jsonResponse({ orders: orders.map(order => orderView(order, actor)) });
    }

    if (path === "/api/account/rights" && method === "POST") {
      requireOrigin(request, services.config.adultOrigin);
      const actor = await principal(request, services, true);
      if (actor.role !== "purchaser") throw new HttpError(403, "account_authentication_required", "Verify the purchaser email to manage stored data.");
      const body = await readJsonObject(request);
      exactKeys(body, ["kind", "orderId"]);
      const orderId = reference(body.orderId, "order");
      const order = await services.ledger.getOrder(orderId);
      if (!order || order.buyerRef !== actor.buyerRef) throw new HttpError(404, "order_not_found", "This purchase was not found.");
      if (body.kind === "export") {
        const draft = await services.ledger.getDraft(orderId);
        const revisions = (await env.ORDER_DB.prepare(`SELECT id,purpose,payload_json AS payload,submitted_at AS submittedAt,
          deadline_at AS deadlineAt,ready_at AS readyAt,status FROM revisions WHERE order_id = ? ORDER BY sequence DESC LIMIT 11`)
          .bind(orderId).all<{id: string;purpose: string;payload: string | null;submittedAt: number;deadlineAt: number;readyAt: number | null;status: string}>()).results;
        const authority = (await env.ORDER_DB.prepare(`SELECT policy_version AS policyVersion,method,recorded_at AS recordedAt,expires_at AS expiresAt,revoked_at AS revokedAt
          FROM authority_evidence WHERE order_id = ? ORDER BY recorded_at DESC LIMIT 101`).bind(orderId).all()).results;
        return jsonResponse({version: 1,scope:"current_family_content",exportedAt: services.now(),order: orderView(order,actor),
          limits:{revisions:10,authority:100},truncated:{revisions:revisions.length>10,authority:authority.length>100},
          draft: draft ? {version: draft.version,payload: draft.payload,savedAt: draft.savedAt} : null,
          revisions: revisions.slice(0,10).map(revision => ({...revision,payload: revision.payload ? JSON.parse(revision.payload) as unknown : null})),authority:authority.slice(0,100)}, 200,
          {"Content-Disposition": 'attachment; filename="family-package-data.json"'});
      }
      if (body.kind !== "delete_content") throw new HttpError(400, "invalid_rights_request", "Choose export or removal of saved family content.");
      if (!overrides.requestContentDeletion) throw new HttpError(503, "deletion_unavailable", "Content removal is temporarily unavailable. Please try again.");
      const result = await overrides.requestContentDeletion({orderId});
      if (result.status === "rejected") throw new HttpError(409, "deletion_conflict", "The content removal request needs review. Please try again.");
      return jsonResponse(result, result.status === "pending" ? 202 : 200);
    }

    if (path === "/api/account/preferences" && (method === "GET" || method === "POST")) {
      if (method === "POST") requireOrigin(request, services.config.adultOrigin);
      const actor = await principal(request, services, method === "POST");
      if (actor.role !== "purchaser") throw new HttpError(403, "account_authentication_required", "Verify the purchaser email to change account preferences.");
      const contacts = createContactStore(env, overrides);
      if (method === "POST") {
        const body = await readJsonObject(request);
        exactKeys(body, ["remindersAllowed"]);
        if (typeof body.remindersAllowed !== "boolean") throw new HttpError(400, "invalid_preference", "Choose whether setup reminders are allowed.");
        if (!await contacts.setRemindersAllowed(actor.buyerRef, body.remindersAllowed)) throw new HttpError(409, "contact_unavailable", "This contact preference is not available.");
      }
      return jsonResponse({ remindersAllowed: await contacts.reminderPreference(actor.buyerRef) ?? false });
    }

    if (path === "/api/helper/claim" && method === "POST") {
      requireOrigin(request, services.config.adultOrigin);
      const body = await readJsonObject(request);
      exactKeys(body, ["token"]);
      const grant = await services.identity.claimHelper({ token: boundedString(body.token, "invitation", 256),
        clientKey: clientKey(request, services), origin: request.headers.get("origin"), method });
      if (!grant || grant.principal.role !== "helper") throw new HttpError(403, "invitation_unavailable", "This invitation is unavailable. Ask the purchaser for a new link.");
      return sessionResponse(grant, services, grant.principal.orderId);
    }

    const match = /^\/api\/orders\/([A-Za-z0-9][A-Za-z0-9_.:-]{0,127})(?:\/(.*))?$/.exec(path);
    if (!match) throw new HttpError(404, "not_found", "This route was not found.");
    const orderId = match[1]!;
    const suffix = match[2] ?? "";
    if (!suffix && method === "GET") {
      const { actor, order } = await ownedOrder(request, services, orderId, "read", false);
      const draft = await services.ledger.getDraft(orderId);
      const revision = order.latestRevisionId ? await services.ledger.getRevision(order.latestRevisionId) : null;
      const expiry = accessExpiresAt(order);
      const assets = order.activeRevisionId && order.contentState === "active" && expiry !== null && services.now() < expiry
        ? (await services.ledger.listArtifacts(order.activeRevisionId)).filter(asset => asset.deletionGeneration === order.deletionGeneration)
          .map(asset => ({ slot: asset.childSlot + 1, kind: asset.kind, url: `/api/orders/${orderId}/assets/${asset.childSlot + 1}/${asset.kind}` })) : [];
      return jsonResponse({ order: orderView(order, actor), draft: draft ? { version: draft.version, payload: draft.payload } : null, revision: revisionView(revision), assets });
    }

    if (suffix === "authority" && (method === "GET" || method === "POST")) {
      if (method === "POST") requireOrigin(request, services.config.adultOrigin);
      const {actor,order} = await ownedOrder(request, services, orderId, "personalize", method === "POST");
      const policy = services.config.childDataApproved ? services.authorityPolicy : null;
      if (method === "POST") {
        if (!policy) throw new HttpError(503, "authority_gate_unavailable", "Personalization is not available yet.");
        const body = await readJsonObject(request);
        exactKeys(body,["policyVersion","confirmed"]);
        if (body.confirmed !== true || body.policyVersion !== policy.version) throw new HttpError(400, "authority_required", "Read and confirm the current adult setup notice before continuing.");
        if (!await services.authority.record(order,actor,policy)) throw new HttpError(409,"authority_conflict","The setup confirmation could not be saved. Reload the purchase.");
      }
      return jsonResponse({required:true,accepted:Boolean(policy && await services.authority.current(order,actor,policy)),
        policy: policy ? {version:policy.version,method:policy.method,notice:policy.notice,expiresInMs:policy.expiresInMs} : null});
    }

    const asset = /^assets\/([1-4])\/(letter_pdf|certificate_pdf|audio_mp3)$/.exec(suffix);
    if (asset && (method === "GET" || method === "HEAD")) {
      await ownedOrder(request, services, orderId, "view", false);
      return serveAuthorizedAsset(request, env, orderId, Number(asset[1]), asset[2] as ArtifactKind, services.now());
    }

    if (suffix === "refund" && method === "GET") {
      await ownedOrder(request, services, orderId, "refund", false);
      const refund = await services.ledger.getRefund(orderId);
      return jsonResponse({ refund: refund ? { state: refund.state, amountMinor: refund.amountMinor, currency: refund.currency } : null });
    }

    requireOrigin(request, services.config.adultOrigin);
    if (suffix === "draft" && method === "PATCH") {
      const { actor, order } = await ownedOrder(request, services, orderId, "personalize", true);
      const policy = services.config.childDataApproved ? services.authorityPolicy : null;
      if (!policy) throw new HttpError(503, "authority_gate_unavailable", "Personalization is not available yet.");
      let authorityRef = await services.authority.current(order,actor,policy);
      // In configured environments authority is established before reading any child payload.
      if (!authorityRef && services.config.mode !== "synthetic") throw new HttpError(403,"authority_required","Read and confirm the adult setup notice before adding details.");
      const body = await readJsonObject(request, 32_768);
      exactKeys(body, ["expectedVersion", "authorityConfirmed", "children"]);
      if (!authorityRef) {
        if (body.authorityConfirmed !== true) throw new HttpError(400, "authority_required", "Confirm the adult setup step before adding details.");
        authorityRef = await services.authority.record(order,actor,policy);
        if (!authorityRef) throw new HttpError(409,"authority_conflict","The setup confirmation could not be saved.");
      }
      let payload: FamilyChecklist;
      try {
        payload = validateChecklist({ children: body.children } as FamilyChecklist);
        await printableFamily(payload);
      } catch { throw new HttpError(400, "invalid_personalization", "Check the family details, supported characters, and field lengths."); }
      const saved = await services.ledger.saveDraft({ orderId, expectedVersion: integerField(body.expectedVersion, "draft version"), payload,
        authorityRef, now: services.now() });
      if (saved.status === "rejected") throw new HttpError(409, "draft_conflict", "The checklist changed or is not editable. Reload the saved details.");
      return jsonResponse({ draft: { version: saved.value.version, payload: saved.value.payload } });
    }

    if ((suffix === "submit" || suffix === "corrections") && method === "POST") {
      const {actor,order} = await ownedOrder(request, services, orderId, "personalize", true);
      const policy = services.config.childDataApproved ? services.authorityPolicy : null;
      if (!policy) throw new HttpError(503, "authority_gate_unavailable", "Personalization is not available yet.");
      if (!await services.authority.current(order,actor,policy)) throw new HttpError(403,"authority_required","Confirm the current adult setup notice before submitting.");
      const body = await readJsonObject(request);
      exactKeys(body, ["expectedDraftVersion", "submissionKey"]);
      const submissionKey = reference(body.submissionKey, "submission");
      const purpose = suffix === "submit" ? "initial" : "correction";
      const submitted = await services.ledger.submitRevision({ orderId,
        revisionId: `r-${await sha256(canonicalJson([orderId, purpose, submissionKey]))}`, submissionKey,
        expectedDraftVersion: integerField(body.expectedDraftVersion, "draft version", 1), purpose,
        recipeVersion: configuredRecipe(env,services), now: services.now() });
      if (submitted.status === "rejected") throw new HttpError(409, "submission_conflict", "This checklist cannot be submitted. Reload the purchase status.");
      const revision = submitted.value;
      const dispatch = overrides.dispatch ?? (async (environment: AdultApiEnv, record: RevisionRecord) => {
        const module = await import("../fulfillment/dispatch");
        await module.dispatchFulfillment(environment, record);
      });
      ctx.waitUntil(dispatch(env, revision).catch(() => { /* Durable outbox reconciliation retries a missed dispatch. */ }));
      return jsonResponse({ revision: revisionView(revision) }, 202);
    }

    if ((suffix === "invitations" || suffix === "presentation") && method === "POST") {
      const { order } = await ownedOrder(request, services, orderId, "delegate", true);
      const body = await readJsonObject(request);
      exactKeys(body, []);
      const purpose = suffix === "invitations" ? "helper" : "viewer";
      const expiry = accessExpiresAt(order);
      if (purpose === "viewer" && (!order.activeRevisionId || expiry === null || expiry <= services.now())) throw new HttpError(409, "package_not_ready", "The package must be ready before presentation access is shared.");
      const cap = await services.identity.createCapability({ ...mutationCredentials(request, services), orderId, purpose,
        ...(purpose === "viewer" && expiry !== null ? { resourceExpiresAt: expiry } : {}) });
      if (!cap) throw new HttpError(403, "sharing_denied", "This session cannot share the purchase.");
      const url = purpose === "helper" ? `${services.config.adultOrigin}/helper#${cap.token}` : `${services.config.viewerOrigin}/#${cap.token}`;
      return jsonResponse({ capabilityId: cap.capabilityId, url, expiresAt: cap.expiresAt }, 201);
    }

    if (suffix === "sharing/revoke" && method === "POST") {
      await ownedOrder(request, services, orderId, "revoke_sharing", true);
      const body = await readJsonObject(request);
      exactKeys(body, ["capabilityId"]);
      const capabilityId = reference(body.capabilityId, "sharing link");
      const inOrder = await env.ORDER_DB.prepare("SELECT id FROM identity_capabilities WHERE id = ? AND order_id = ?").bind(capabilityId, orderId).first();
      if (!inOrder || !await services.identity.revokeCapability({ ...mutationCredentials(request, services), capabilityId })) throw new HttpError(404, "sharing_not_found", "This sharing link was not found.");
      return jsonResponse({ ok: true });
    }

    if (suffix === "help" && method === "POST") {
      await ownedOrder(request, services, orderId, "refund", true);
      const body = await readJsonObject(request);
      exactKeys(body, []);
      await services.ledger.ensureDeadlineRefund({ orderId, now: services.now() });
      const delivery = !await services.ledger.getRefund(orderId) && overrides.verifyDeliveryDefect
        ? await overrides.verifyDeliveryDefect({orderId}) : undefined;
      const refund = await services.ledger.getRefund(orderId);
      return jsonResponse({ refund: refund ? { state: refund.state, amountMinor: refund.amountMinor, currency: refund.currency } : null,
        ...(delivery ? {delivery} : {}) });
    }

    throw new HttpError(404, "not_found", "This route was not found.");
  } catch (error) {
    return errorResponse(error);
  }
}
