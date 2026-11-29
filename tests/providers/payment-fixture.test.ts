import { describe, expect, it } from "vitest";
import { FixturePaymentProvider } from "../../src/providers/fixtures/payment";
import { FixtureEmailProvider } from "../../src/providers/fixtures/email";
import { signFixtureWebhook, verifyWebhookSignature } from "../../src/providers/webhook-signature";
import type { RefundCommand } from "../../src/providers/contracts";

const now = 1_800_000_000_000;
const secret = "synthetic-webhook-secret";

describe("raw webhook authentication", () => {
  it("authenticates exact bytes, rotated signatures, and a bounded clock window", async () => {
    const raw = '{"id":"event_fixture","kind":"checkout.paid"}';
    const signature = await signFixtureWebhook(raw, secret, now);
    expect(await verifyWebhookSignature(raw, signature, secret, now)).toBe(true);
    expect(await verifyWebhookSignature(raw, `${signature},v1=${"0".repeat(64)}`, secret, now)).toBe(true);
    expect(await verifyWebhookSignature(`${raw} `, signature, secret, now)).toBe(false);
    expect(await verifyWebhookSignature(raw, signature, "another-secret", now)).toBe(false);
    expect(await verifyWebhookSignature(raw, signature, secret, now + 301_000)).toBe(false);
    expect(await verifyWebhookSignature(raw, `${signature},t=${now / 1000}`, secret, now)).toBe(false);
  });
});

describe("payment fixture reconciliation", () => {
  it("reconciles acceptance after a timeout without creating a second refund", async () => {
    const provider = new FixturePaymentProvider({ amountMinor: 999, signingSecret: secret, refundFaults: ["timeout_after_acceptance"] });
    const checkout = await provider.createCheckout({ attemptId: "attempt_fixture", purchaserEmail: "adult@example.invalid", idempotencyKey: "checkout:fixture" });
    if (checkout.status !== "accepted") throw new Error("fixture_failed");
    const paid = provider.markPaid(checkout.reference);
    const refund: RefundCommand = { obligationId: "obligation_fixture", paymentReference: paid.paymentReference!, amountMinor: 999, currency: "usd", idempotencyKey: "refund:fixture" };
    expect(await provider.refund(refund)).toMatchObject({ status: "unknown" });
    const recovered = await provider.reconcileRefund(refund);
    expect(recovered).toMatchObject({ status: "accepted", value: { state: "pending", amountMinor: 999 } });
    if (recovered.status !== "accepted") throw new Error("fixture_failed");
    provider.setRefundState(recovered.reference, "succeeded");
    expect(await provider.reconcileRefund(refund)).toMatchObject({ status: "accepted", value: { state: "succeeded" } });
    expect(await provider.reconcileRefund({ ...refund, amountMinor: 900 })).toMatchObject({ status: "failed", code: "idempotency_conflict" });
    expect(await provider.refund({ ...refund, obligationId: "second_obligation", idempotencyKey: "refund:second" })).toMatchObject({ status: "failed", code: "rejected" });
    expect(provider.refundEngine.inspect().effects).toBe(1);
  });

  it("rejects a signed event whose financial data does not match the authoritative payment", async () => {
    const provider = new FixturePaymentProvider();
    const checkout = await provider.createCheckout({ attemptId: "attempt_fixture", purchaserEmail: "adult@example.invalid", idempotencyKey: "checkout:fixture" });
    if (checkout.status !== "accepted") throw new Error("fixture_failed");
    const paid = provider.markPaid(checkout.reference);
    const raw = JSON.stringify({ id: "event_fixture", kind: "checkout.paid", checkout: { ...paid, amountMinor: 1 } });
    expect(await provider.verifyWebhook(raw, await signFixtureWebhook(raw, secret, now), now)).toBeNull();
  });

  it("does not pay one logical obligation twice under different request keys", async () => {
    const provider = new FixturePaymentProvider();
    const checkout = await provider.createCheckout({ attemptId: "attempt_fixture", purchaserEmail: "adult@example.invalid", idempotencyKey: "checkout:fixture" });
    if (checkout.status !== "accepted") throw new Error("fixture_failed");
    const paid = provider.markPaid(checkout.reference);
    const command: RefundCommand = { obligationId: "obligation_fixture", paymentReference: paid.paymentReference!, amountMinor: 400, currency: "usd", idempotencyKey: "refund:first" };
    const outcomes = await Promise.all([provider.refund(command), provider.refund({ ...command, idempotencyKey: "refund:second" })]);
    expect(outcomes.filter(result => result.status === "accepted")).toHaveLength(1);
    expect(outcomes.filter(result => result.status === "failed" && result.code === "idempotency_conflict")).toHaveLength(1);
    expect(provider.refundEngine.inspect().effects).toBe(1);
  });
});

describe("private fixture notification output", () => {
  it("deduplicates delivery without storing the mailbox or OTP in the delivery report", async () => {
    const provider = new FixtureEmailProvider({ challenge_fixture: "adult@example.invalid" });
    const command = { recipientId: "challenge_fixture", idempotencyKey: "otp:fixture", purpose: "otp" as const, otpCode: "123456" };
    await provider.send(command);
    await provider.send(command);
    expect(provider.deliveries).toEqual([{ recipientId: "challenge_fixture", purpose: "otp" }]);
    expect(JSON.stringify(provider.deliveries)).not.toMatch(/123456|adult@example/);
    expect(await provider.send({ ...command, recipientId: "unknown" })).toMatchObject({ status: "failed", code: "invalid_request" });
  });
});
