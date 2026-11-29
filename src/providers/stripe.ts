import type { CheckoutCommand, CheckoutRecord, PaymentProvider, ProviderOutcome, RefundCommand, RefundRecord, VerifiedPaymentEvent } from "./contracts";
import { failed, validActionKey, ZERO_USAGE } from "./shared";
import { readBoundedJson, type ProviderFetch } from "./http";
import { verifyWebhookSignature } from "./webhook-signature";

export const STRIPE_API_VERSION = "2026-11-18.endive";
export interface StripeConfiguration {
  secretKey: string;
  webhookSecret: string;
  priceId: string;
  amountMinor: number;
  currency: "usd";
  offerVersion: string;
  adultOrigin: string;
  mode: "test" | "live";
  retainedOffers?: Readonly<Record<string, { priceId: string; amountMinor: number }>>;
}
export type RefundInspection = { status: "unknown" } | {
  status: "verified"; refund: RefundRecord | null; creditedMinor: number; paymentAmountMinor: number; disputeOpen: boolean; pendingOtherRefund: boolean;
};
type Json = Record<string, unknown>;
function object(value: unknown): Json | null { return value && typeof value === "object" && !Array.isArray(value) ? value as Json : null; }
function opaque(value: unknown): value is string { return typeof value === "string" && /^[A-Za-z0-9][A-Za-z0-9_.:-]{0,127}$/.test(value); }
function identifier(value: unknown, prefix: string): value is string { return typeof value === "string" && new RegExp(`^${prefix}_[A-Za-z0-9_]{1,200}$`).test(value); }
function unknown<T>(): ProviderOutcome<T> { return { status: "unknown", code: "response_unverified", reconcileRequired: true, usage: { ...ZERO_USAGE, certainty: "upper_bound" } }; }
function accepted<T>(reference: string, value: T, replayed = false): ProviderOutcome<T> { return { status: "accepted", reference, value, replayed, usage: { ...ZERO_USAGE } }; }

/** Narrow hosted-Checkout adapter; no automatic network retries or configurable API host. */
export class StripePaymentProvider implements PaymentProvider {
  constructor(private readonly config: StripeConfiguration, private readonly fetcher: ProviderFetch = fetch) {
    const origin = new URL(config.adultOrigin);
    if (origin.origin !== config.adultOrigin || origin.protocol !== "https:" || origin.username || origin.password
      || !Number.isSafeInteger(config.amountMinor) || config.amountMinor < 1 || config.currency !== "usd"
      || !identifier(config.priceId, "price") || !opaque(config.offerVersion)
      || !config.secretKey.startsWith(config.mode === "live" ? "sk_live_" : "sk_test_")
      || !config.webhookSecret.startsWith("whsec_")) throw new Error("payment_configuration_invalid");
    for (const [version, offer] of Object.entries(config.retainedOffers ?? {})) {
      if (!opaque(version) || !offer || !identifier(offer.priceId, "price") || !Number.isSafeInteger(offer.amountMinor) || offer.amountMinor < 1
        || (version === config.offerVersion && (offer.priceId !== config.priceId || offer.amountMinor !== config.amountMinor))) throw new Error("retained_offer_configuration_invalid");
    }
  }

  private offer(version: unknown): { priceId: string; amountMinor: number } | null {
    if (version === this.config.offerVersion) return { priceId: this.config.priceId, amountMinor: this.config.amountMinor };
    return typeof version === "string" && Object.hasOwn(this.config.retainedOffers ?? {}, version) ? this.config.retainedOffers![version]! : null;
  }

  private async request(path: string, method: "GET" | "POST", body?: URLSearchParams, idempotencyKey?: string): Promise<ProviderOutcome<Json>> {
    if (!path.startsWith("/v1/")) return failed("invalid_request");
    const headers = new Headers({ Authorization: `Bearer ${this.config.secretKey}`, "Stripe-Version": STRIPE_API_VERSION });
    if (body) headers.set("Content-Type", "application/x-www-form-urlencoded");
    if (idempotencyKey) headers.set("Idempotency-Key", idempotencyKey);
    try {
      const response = await this.fetcher(`https://api.stripe.com${path}`, {
        method, headers, ...(body ? { body: body.toString() } : {}), redirect: "error", signal: AbortSignal.timeout(30_000),
      });
      if (response.status === 429) return failed("rate_limited", true);
      if (response.status >= 500 || response.status === 409) return unknown();
      if (!response.ok) return failed(response.status === 404 ? "not_found" : "rejected");
      const value = object(await readBoundedJson(response, 256 * 1024));
      return value ? accepted(String(value.id ?? "verified-response"), value, response.headers.get("idempotent-replayed") === "true") : unknown();
    } catch { return unknown(); }
  }

  private checkout(value: unknown): CheckoutRecord | null {
    const session = object(value);
    if (!session || session.object !== "checkout.session" || !identifier(session.id, "cs")
      || session.livemode !== (this.config.mode === "live") || session.mode !== "payment"
      || session.currency !== this.config.currency) return null;
    const metadata = object(session.metadata);
    const offer = this.offer(metadata?.offer_version);
    if (!metadata || !offer || session.amount_total !== offer.amountMinor || !opaque(metadata.attempt_id)
      || session.client_reference_id !== metadata.attempt_id) return null;
    const items = object(session.line_items);
    if (!items || items.has_more !== false || !Array.isArray(items.data) || items.data.length !== 1) return null;
    const item = object(items.data[0]);
    if (!item || item.quantity !== 1 || object(item.price)?.id !== offer.priceId) return null;
    const state = session.status === "expired" ? "expired" : session.status === "complete" && session.payment_status === "paid" ? "paid" : session.status === "open" && session.payment_status === "unpaid" ? "open" : null;
    if (!state || (state === "paid" && !identifier(session.payment_intent, "pi"))) return null;
    let url = `${this.config.adultOrigin}/account`;
    if (state === "open") {
      if (typeof session.url !== "string") return null;
      const parsed = new URL(session.url);
      if (parsed.origin !== "https://checkout.stripe.com" || parsed.username || parsed.password) return null;
      url = parsed.href;
    }
    return { reference: session.id, attemptId: metadata.attempt_id, offerVersion: String(metadata.offer_version), url, amountMinor: offer.amountMinor, currency: "usd", state,
      ...(state === "paid" ? { paymentReference: session.payment_intent as string } : {}) };
  }

  async createCheckout(command: CheckoutCommand): Promise<ProviderOutcome<CheckoutRecord>> {
    if (!opaque(command.attemptId) || !opaque(command.orderId) || !validActionKey(command.idempotencyKey)
      || command.purchaserEmail.length > 254 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(command.purchaserEmail)) return failed("invalid_request");
    const body = new URLSearchParams({ mode: "payment", "line_items[0][price]": this.config.priceId,
      "line_items[0][quantity]": "1", "payment_method_types[0]": "card", customer_email: command.purchaserEmail,
      client_reference_id: command.attemptId, "metadata[attempt_id]": command.attemptId, "metadata[offer_version]": this.config.offerVersion,
      "payment_intent_data[metadata][attempt_id]": command.attemptId,
      "payment_intent_data[metadata][offer_version]": this.config.offerVersion,
      success_url: `${this.config.adultOrigin}/checkout/return?orderId=${encodeURIComponent(command.orderId)}`,
      cancel_url: `${this.config.adultOrigin}/checkout/cancel?orderId=${encodeURIComponent(command.orderId)}`,
      "expand[0]": "line_items", "allow_promotion_codes": "false", "automatic_tax[enabled]": "false",
    });
    const result = await this.request("/v1/checkout/sessions", "POST", body, command.idempotencyKey);
    if (result.status !== "accepted") return result;
    try {
      const value = this.checkout(result.value);
      return value && value.attemptId === command.attemptId && value.offerVersion === this.config.offerVersion ? accepted(value.reference, value, result.replayed) : unknown();
    } catch { return unknown(); }
  }

  async getCheckout(reference: string): Promise<ProviderOutcome<CheckoutRecord>> {
    if (!identifier(reference, "cs")) return failed("invalid_request");
    const result = await this.request(`/v1/checkout/sessions/${encodeURIComponent(reference)}?expand%5B%5D=line_items`, "GET");
    if (result.status !== "accepted") return result;
    try { const value = this.checkout(result.value); return value && value.reference === reference ? accepted(value.reference, value) : unknown(); }
    catch { return unknown(); }
  }

  private refundRecord(value: unknown): RefundRecord | null {
    const refund = object(value);
    if (!refund || refund.object !== "refund" || !identifier(refund.id, "re") || !identifier(refund.payment_intent, "pi")
      || refund.currency !== "usd" || !Number.isSafeInteger(refund.amount) || Number(refund.amount) < 1) return null;
    const state = refund.status === "succeeded" ? "succeeded" : ["pending", "requires_action"].includes(String(refund.status)) ? "pending" : ["failed", "canceled"].includes(String(refund.status)) ? "failed" : null;
    return state ? { reference: refund.id, paymentReference: refund.payment_intent, amountMinor: Number(refund.amount), currency: "usd", state } : null;
  }

  async getRefund(reference: string): Promise<ProviderOutcome<RefundRecord>> {
    if (!identifier(reference, "re")) return failed("invalid_request");
    const result = await this.request(`/v1/refunds/${encodeURIComponent(reference)}`, "GET");
    if (result.status !== "accepted") return result;
    const refund = this.refundRecord(result.value);
    return refund?.reference === reference ? accepted(refund.reference, refund) : unknown();
  }

  private dispute(value: unknown): NonNullable<VerifiedPaymentEvent["dispute"]> | null {
    const item = object(value);
    if (!item || item.object !== "dispute" || !identifier(item.id, "du") || !identifier(item.payment_intent, "pi")
      || item.livemode !== (this.config.mode === "live") || item.currency !== "usd") return null;
    const state = item.status === "won" || item.status === "warning_closed" ? "won" : item.status === "lost" ? "lost"
      : ["warning_needs_response", "warning_under_review", "needs_response", "under_review"].includes(String(item.status)) ? "open" : null;
    return state ? { reference: item.id, paymentReference: item.payment_intent, state } : null;
  }

  async inspectDisputes(paymentReference: string): Promise<{ status: "verified"; state: "none" | "open" | "won" | "lost" } | { status: "unknown" }> {
    if (!identifier(paymentReference, "pi")) return { status: "unknown" };
    const result = await this.request(`/v1/disputes?${new URLSearchParams({ payment_intent: paymentReference, limit: "100" })}`, "GET");
    if (result.status !== "accepted" || result.value.object !== "list" || result.value.has_more !== false || !Array.isArray(result.value.data) || result.value.data.length > 100) return { status: "unknown" };
    let state: "none" | "open" | "won" | "lost" = "none";
    for (const value of result.value.data) {
      const dispute = this.dispute(value);
      if (!dispute || dispute.paymentReference !== paymentReference) return { status: "unknown" };
      if (dispute.state === "lost") state = "lost";
      else if (dispute.state === "open" && state !== "lost") state = "open";
      else if (state === "none") state = "won";
    }
    return { status: "verified", state };
  }

  async inspectRefundLedger(command: RefundCommand): Promise<RefundInspection> {
    if (!opaque(command.obligationId) || !identifier(command.paymentReference, "pi") || command.currency !== "usd"
      || !Number.isSafeInteger(command.amountMinor) || command.amountMinor < 1) return { status: "unknown" };
    const paymentResult = await this.request(`/v1/payment_intents/${encodeURIComponent(command.paymentReference)}?expand%5B%5D=latest_charge`, "GET");
    if (paymentResult.status !== "accepted") return { status: "unknown" };
    const payment = paymentResult.value;
    const charge = object(payment.latest_charge);
    const offer = this.offer(object(payment.metadata)?.offer_version);
    if (payment.id !== command.paymentReference || payment.object !== "payment_intent" || payment.status !== "succeeded"
      || payment.livemode !== (this.config.mode === "live") || payment.currency !== "usd" || !offer || payment.amount_received !== offer.amountMinor
      || !charge || !Number.isSafeInteger(charge.amount_refunded) || typeof charge.disputed !== "boolean") return { status: "unknown" };
    let cursor = "";
    let creditedMinor = 0;
    let matched: RefundRecord | null = null;
    let pendingOtherRefund = false;
    for (let page = 0; page < 5; page++) {
      const query = new URLSearchParams({ payment_intent: command.paymentReference, limit: "100", ...(cursor ? { starting_after: cursor } : {}) });
      const result = await this.request(`/v1/refunds?${query}`, "GET");
      if (result.status !== "accepted" || result.value.object !== "list" || !Array.isArray(result.value.data)
        || typeof result.value.has_more !== "boolean" || result.value.data.length > 100) return { status: "unknown" };
      for (const raw of result.value.data) {
        const record = this.refundRecord(raw);
        if (!record || record.paymentReference !== command.paymentReference) return { status: "unknown" };
        const match = object(object(raw)?.metadata)?.obligation_id === command.obligationId;
        if (match) {
          if (matched || record.amountMinor !== command.amountMinor) return { status: "unknown" };
          matched = record;
        } else if (record.state === "pending") pendingOtherRefund = true;
        if (record.state === "succeeded") creditedMinor += record.amountMinor;
        cursor = record.reference;
      }
      if (!result.value.has_more) {
        if (creditedMinor !== charge.amount_refunded || creditedMinor > offer.amountMinor) return { status: "unknown" };
        return { status: "verified", refund: matched, creditedMinor, paymentAmountMinor: offer.amountMinor, disputeOpen: charge.disputed, pendingOtherRefund };
      }
      if (!cursor || result.value.data.length === 0) return { status: "unknown" };
    }
    return { status: "unknown" };
  }

  async reconcileRefund(command: RefundCommand): Promise<ProviderOutcome<RefundRecord>> {
    const inspection = await this.inspectRefundLedger(command);
    if (inspection.status !== "verified") return unknown();
    return inspection.refund ? accepted(inspection.refund.reference, inspection.refund, true) : failed("not_found");
  }

  async refund(command: RefundCommand): Promise<ProviderOutcome<RefundRecord>> {
    if (!validActionKey(command.idempotencyKey)) return failed("invalid_request");
    // Reconcile the complete payment history even after the provider's key retention ends.
    const inspection = await this.inspectRefundLedger(command);
    if (inspection.status !== "verified") return unknown();
    if (inspection.refund) return accepted(inspection.refund.reference, inspection.refund, true);
    if (inspection.disputeOpen || inspection.pendingOtherRefund || inspection.creditedMinor > 0
      || command.amountMinor !== inspection.paymentAmountMinor) return failed("rejected");
    const body = new URLSearchParams({ payment_intent: command.paymentReference, amount: String(command.amountMinor),
      "metadata[obligation_id]": command.obligationId });
    const result = await this.request("/v1/refunds", "POST", body, command.idempotencyKey);
    if (result.status !== "accepted") return result;
    const value = this.refundRecord(result.value);
    return value && value.paymentReference === command.paymentReference && value.amountMinor === command.amountMinor
      && object(result.value.metadata)?.obligation_id === command.obligationId ? accepted(value.reference, value, result.replayed) : unknown();
  }

  async verifyWebhook(rawBody: string, signature: string, nowMs: number): Promise<VerifiedPaymentEvent | null> {
    if (!await verifyWebhookSignature(rawBody, signature, this.config.webhookSecret, nowMs)) return null;
    try {
      const event = object(JSON.parse(rawBody));
      const resource = object(object(event?.data)?.object);
      if (!event || !resource || !identifier(event.id, "evt") || event.object !== "event"
        || event.livemode !== (this.config.mode === "live") || event.api_version !== STRIPE_API_VERSION
        || !Number.isSafeInteger(event.created) || Number(event.created) < 0 || Number(event.created) * 1000 > nowMs + 300_000) return null;
      if (["checkout.session.completed", "checkout.session.async_payment_succeeded", "checkout.session.expired"].includes(String(event.type))) {
        if (!identifier(resource.id, "cs")) return null;
        const checkout = await this.getCheckout(resource.id);
        if (checkout.status !== "accepted" || checkout.value.state === "open") return null;
        const expected = event.type === "checkout.session.expired" ? "expired" : "paid";
        if (checkout.value.state !== expected) return null;
        return { id: event.id, occurredAt: Number(event.created) * 1000,
          kind: expected === "paid" ? "checkout.paid" : "checkout.expired", checkout: checkout.value };
      }
      if (["refund.created", "refund.updated", "refund.failed"].includes(String(event.type))) {
        if (!identifier(resource.id, "re")) return null;
        const refund = await this.getRefund(resource.id);
        return refund.status === "accepted" ? { id: event.id, occurredAt: Number(event.created) * 1000, kind: "refund.updated", refund: refund.value } : null;
      }
      if (["charge.dispute.created", "charge.dispute.updated", "charge.dispute.closed"].includes(String(event.type))) {
        if (!identifier(resource.id, "du")) return null;
        const result = await this.request(`/v1/disputes/${encodeURIComponent(resource.id)}`, "GET");
        const dispute = result.status === "accepted" ? this.dispute(result.value) : null;
        return dispute ? { id: event.id, occurredAt: Number(event.created) * 1000, kind: "dispute.updated", dispute } : null;
      }
      return null;
    } catch { return null; }
  }
}

/** Private deployment configuration; construction never contacts Stripe. */
export function createStripePaymentProvider(env: object, fetcher: ProviderFetch = fetch): StripePaymentProvider {
  const value = env as Record<string, unknown>;
  if (!["staging", "production"].includes(String(value.APP_MODE)) || typeof value.PAYMENT_APPROVAL_VERSION !== "string"
    || !value.PAYMENT_APPROVAL_VERSION) throw new Error("payment_configuration_required");
  const retainedOffers: unknown = typeof value.STRIPE_OFFER_CATALOG === "string" ? JSON.parse(value.STRIPE_OFFER_CATALOG) : undefined;
  if (retainedOffers !== undefined && (!retainedOffers || typeof retainedOffers !== "object" || Array.isArray(retainedOffers))) throw new Error("retained_offer_configuration_invalid");
  return new StripePaymentProvider({ secretKey: String(value.STRIPE_SECRET_KEY ?? ""), webhookSecret: String(value.STRIPE_WEBHOOK_SECRET ?? ""),
    priceId: String(value.STRIPE_PRICE_ID ?? ""), amountMinor: Number(value.OFFER_AMOUNT_MINOR), currency: "usd",
    offerVersion: String(value.OFFER_VERSION ?? ""), adultOrigin: String(value.ADULT_ORIGIN ?? ""), mode: value.APP_MODE === "production" ? "live" : "test",
    ...(retainedOffers ? { retainedOffers: retainedOffers as NonNullable<StripeConfiguration["retainedOffers"]> } : {}) }, fetcher);
}
