import { describe, expect, it, vi } from "vitest";
import { STRIPE_API_VERSION, StripePaymentProvider, type StripeConfiguration } from "../../src/providers/stripe";
import { signFixtureWebhook } from "../../src/providers/webhook-signature";
import type { RefundCommand } from "../../src/providers/contracts";
import type { ProviderFetch } from "../../src/providers/http";

const config: StripeConfiguration = { secretKey: "sk_test_synthetic", webhookSecret: "whsec_synthetic", priceId: "price_family", amountMinor: 999,
  currency: "usd", offerVersion: "family-v1", adultOrigin: "https://adult.invalid", mode: "test" };
const command: RefundCommand = { obligationId: "order-fixture", paymentReference: "pi_fixture", amountMinor: 999, currency: "usd", idempotencyKey: "refund:order-fixture" };
const checkout = { id: "cs_test_fixture", object: "checkout.session", livemode: false, mode: "payment", amount_total: 999, currency: "usd",
  metadata: { attempt_id: "attempt-fixture", offer_version: "family-v1" }, client_reference_id: "attempt-fixture",
  line_items: { has_more: false, data: [{ quantity: 1, price: { id: "price_family" } }] }, status: "open", payment_status: "unpaid", url: "https://checkout.stripe.com/c/pay/fixture" };
function response(body: unknown, status = 200): Response { return new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } }); }
const payment = { id: "pi_fixture", object: "payment_intent", status: "succeeded", livemode: false, currency: "usd", amount_received: 999, metadata: { offer_version: "family-v1" }, latest_charge: { amount_refunded: 0, disputed: false } };
const refund = { id: "re_fixture", object: "refund", payment_intent: "pi_fixture", amount: 999, currency: "usd", status: "succeeded", metadata: { obligation_id: "order-fixture" } };

describe("Stripe boundary contract fixtures", () => {
  it("continues reconciling retained paid offers after the current price changes", async () => {
    const next = { ...config, amountMinor: 1499, priceId: "price_new_family", offerVersion: "family-v2", retainedOffers: { "family-v1": { priceId: "price_family", amountMinor: 999 } } };
    const fetcher = vi.fn<ProviderFetch>(async input => String(input).includes("checkout/sessions") ? response(checkout)
      : String(input).includes("payment_intents") ? response(payment) : response({ object: "list", has_more: false, data: [] }));
    const provider = new StripePaymentProvider(next, fetcher);
    expect(await provider.getCheckout("cs_test_fixture")).toMatchObject({ status: "accepted", value: { amountMinor: 999, offerVersion: "family-v1" } });
    expect(await provider.inspectRefundLedger(command)).toMatchObject({ status: "verified", paymentAmountMinor: 999, creditedMinor: 0 });
  });
  it("sends one fixed-price hosted checkout with opaque metadata and a nonce-free return URL", async () => {
    const fetcher = vi.fn<ProviderFetch>(async () => response(checkout));
    const result = await new StripePaymentProvider(config, fetcher).createCheckout({ attemptId: "attempt-fixture", orderId: "order-fixture", purchaserEmail: "adult@example.invalid", idempotencyKey: "checkout:attempt-fixture" });
    expect(result).toMatchObject({ status: "accepted", value: { reference: "cs_test_fixture", attemptId: "attempt-fixture", amountMinor: 999 } });
    expect(fetcher).toHaveBeenCalledTimes(1);
    const [url, init] = fetcher.mock.calls[0]!;
    expect(url).toBe("https://api.stripe.com/v1/checkout/sessions");
    const body = new URLSearchParams(String(init?.body));
    expect(body.get("line_items[0][price]")).toBe("price_family");
    expect(body.get("success_url")).toBe("https://adult.invalid/checkout/return?orderId=order-fixture");
    expect(body.get("metadata[attempt_id]")).toBe("attempt-fixture");
    expect(new Headers(init?.headers).get("Stripe-Version")).toBe(STRIPE_API_VERSION);
    expect(init?.redirect).toBe("error");
  });

  it.each([{ amount_total: 998 }, { currency: "eur" }, { livemode: true }, { client_reference_id: "other" },
    { line_items: { has_more: false, data: [{ quantity: 2, price: { id: "price_family" } }] } },
    { url: "https://checkout.stripe.com.evil.invalid/" }])("keeps a mismatched checkout uncertain: %j", async mismatch => {
    const fetcher = vi.fn<ProviderFetch>(async () => response({ ...checkout, ...mismatch }));
    expect(await new StripePaymentProvider(config, fetcher).getCheckout("cs_test_fixture")).toMatchObject({ status: "unknown", reconcileRequired: true });
  });

  it("does not retry after a timeout or an ambiguous server failure", async () => {
    const fetcher = vi.fn<ProviderFetch>(async () => { throw new Error("synthetic network loss"); });
    expect(await new StripePaymentProvider(config, fetcher).createCheckout({ attemptId: "attempt-fixture", orderId: "order-fixture", purchaserEmail: "adult@example.invalid", idempotencyKey: "checkout:attempt-fixture" })).toMatchObject({ status: "unknown" });
    expect(fetcher).toHaveBeenCalledTimes(1);
  });

  it("finds a completed refund after idempotency-key retention without issuing another POST", async () => {
    const fetcher = vi.fn<ProviderFetch>(async input => String(input).includes("payment_intents/")
      ? response({ ...payment, latest_charge: { amount_refunded: 999, disputed: false } })
      : response({ object: "list", has_more: false, data: [refund] }));
    expect(await new StripePaymentProvider(config, fetcher).refund(command)).toMatchObject({ status: "accepted", replayed: true, value: { state: "succeeded" } });
    expect(fetcher.mock.calls.every(([, init]) => init?.method === "GET")).toBe(true);
  });

  it("keeps pending money movement pending and never posts a second refund", async () => {
    const fetcher = vi.fn<ProviderFetch>(async input => String(input).includes("payment_intents/") ? response(payment)
      : response({ object: "list", has_more: false, data: [{ ...refund, status: "pending" }] }));
    expect(await new StripePaymentProvider(config, fetcher).refund(command)).toMatchObject({ status: "accepted", value: { state: "pending" } });
    expect(fetcher.mock.calls.every(([, init]) => init?.method === "GET")).toBe(true);
  });

  it("refuses competing credit while a dispute or unrelated pending refund exists", async () => {
    for (const disputed of [true, false]) {
      const fetcher = vi.fn<ProviderFetch>(async input => String(input).includes("payment_intents/")
        ? response({ ...payment, latest_charge: { amount_refunded: 0, disputed } })
        : response({ object: "list", has_more: false, data: disputed ? [] : [{ ...refund, metadata: {}, status: "pending" }] }));
      expect(await new StripePaymentProvider(config, fetcher).refund(command)).toMatchObject({ status: "failed", code: "rejected" });
      expect(fetcher.mock.calls.every(([, init]) => init?.method === "GET")).toBe(true);
    }
  });

  it("issues a refund only after a complete consistent credit history and verifies the result", async () => {
    const fetcher = vi.fn<ProviderFetch>(async (input, init) => init?.method === "POST" ? response(refund)
      : String(input).includes("payment_intents/") ? response(payment) : response({ object: "list", has_more: false, data: [] }));
    expect(await new StripePaymentProvider(config, fetcher).refund(command)).toMatchObject({ status: "accepted", replayed: false, value: { amountMinor: 999 } });
    const writes = fetcher.mock.calls.filter(([, init]) => init?.method === "POST");
    expect(writes).toHaveLength(1);
    expect(new Headers(writes[0]?.[1]?.headers).get("Idempotency-Key")).toBe("refund:order-fixture");
  });

  it("checks the exact raw signed event, pinned version and retrieved product before accepting payment", async () => {
    const now = 1_800_000_000_000;
    const event = { id: "evt_fixture", object: "event", api_version: STRIPE_API_VERSION, livemode: false,
      created: now / 1000, type: "checkout.session.completed", data: { object: { id: "cs_test_fixture" } } };
    const fetcher = vi.fn<ProviderFetch>(async () => response({ ...checkout, status: "complete", payment_status: "paid", payment_intent: "pi_fixture", url: null }));
    const provider = new StripePaymentProvider(config, fetcher);
    const body = JSON.stringify(event);
    const signature = await signFixtureWebhook(body, config.webhookSecret, now);
    expect(await provider.verifyWebhook(`${body} `, signature, now)).toBeNull();
    expect(fetcher).not.toHaveBeenCalled();
    expect(await provider.verifyWebhook(body, signature, now)).toMatchObject({ id: "evt_fixture", kind: "checkout.paid", checkout: { paymentReference: "pi_fixture" } });
    const differentVersion = JSON.stringify({ ...event, api_version: "2020-01-01" });
    expect(await provider.verifyWebhook(differentVersion, await signFixtureWebhook(differentVersion, config.webhookSecret, now), now)).toBeNull();
  });
});
