import type { CheckoutCommand, CheckoutRecord, PaymentProvider, ProviderOutcome, RefundCommand, RefundRecord, VerifiedPaymentEvent } from "../contracts";
import { canonicalJson, failed, sha256, validActionKey, ZERO_USAGE } from "../shared";
import { verifyWebhookSignature } from "../webhook-signature";
import { FixtureEngine } from "./engine";
import type { FixtureFault } from "./engine";

export class FixturePaymentProvider implements PaymentProvider {
  readonly checkoutEngine: FixtureEngine<CheckoutRecord>;
  readonly refundEngine: FixtureEngine<RefundRecord>;
  private readonly checkouts = new Map<string, CheckoutRecord>();
  private readonly refunds = new Map<string, RefundRecord>();
  private readonly obligations = new Map<string, { command: RefundCommand; reference: string }>();

  constructor(private readonly configuration: {
    amountMinor: number;
    signingSecret: string;
    checkoutFaults?: readonly FixtureFault[];
    refundFaults?: readonly FixtureFault[];
  } = { amountMinor: 999, signingSecret: "synthetic-webhook-secret" }) {
    if (!Number.isSafeInteger(configuration.amountMinor) || configuration.amountMinor <= 0) throw new Error("invalid_fixture_offer");
    this.checkoutEngine = new FixtureEngine("fixture_checkout", configuration.checkoutFaults);
    this.refundEngine = new FixtureEngine("fixture_refund", configuration.refundFaults);
  }

  async createCheckout(command: CheckoutCommand): Promise<ProviderOutcome<CheckoutRecord>> {
    if (!validActionKey(command.attemptId) || !/^[^\s<>@]+@[^\s<>@]+\.[^\s<>@]+$/.test(command.purchaserEmail) || command.purchaserEmail.length > 254) {
      return failed("invalid_request");
    }
    const reference = `fixture_checkout_${(await sha256(command.idempotencyKey)).slice(0, 24)}`;
    return this.checkoutEngine.execute(command.idempotencyKey, command, () => {
      const record: CheckoutRecord = {
        reference, url: `https://checkout.fixture.invalid/${reference}`,
        amountMinor: this.configuration.amountMinor, currency: "usd", state: "open",
      };
      this.checkouts.set(reference, record);
      return record;
    }, { ...ZERO_USAGE });
  }

  async getCheckout(reference: string): Promise<ProviderOutcome<CheckoutRecord>> {
    const value = this.checkouts.get(reference);
    return value ? { status: "accepted", reference, value: structuredClone(value), usage: { ...ZERO_USAGE }, replayed: true } : failed("not_found");
  }

  markPaid(reference: string): CheckoutRecord {
    const checkout = this.checkouts.get(reference);
    if (!checkout || checkout.state === "expired") throw new Error("fixture_checkout_not_payable");
    checkout.state = "paid";
    checkout.paymentReference = `fixture_payment_${reference.slice(-24)}`;
    return structuredClone(checkout);
  }

  expire(reference: string): void {
    const checkout = this.checkouts.get(reference);
    if (!checkout || checkout.state === "paid") throw new Error("fixture_checkout_not_expirable");
    checkout.state = "expired";
  }

  async refund(command: RefundCommand): Promise<ProviderOutcome<RefundRecord>> {
    if (!validActionKey(command.obligationId) || command.currency !== "usd"
      || !Number.isSafeInteger(command.amountMinor) || command.amountMinor <= 0) return failed("invalid_request");
    const checkout = [...this.checkouts.values()].find((item) => item.paymentReference === command.paymentReference && item.state === "paid");
    if (!checkout) return failed("not_found");
    const reference = `fixture_refund_${(await sha256(command.idempotencyKey)).slice(0, 24)}`;
    try {
      return await this.refundEngine.execute(command.idempotencyKey, command, () => {
        const obligation = this.obligations.get(command.obligationId);
        if (obligation && canonicalJson(obligation.command) !== canonicalJson(command)) throw new Error("fixture_refund_obligation_conflict");
        const credited = [...this.refunds.values()].filter((item) => item.paymentReference === command.paymentReference && item.state !== "failed")
          .reduce((total, item) => total + item.amountMinor, 0);
        if (credited + command.amountMinor > checkout.amountMinor) throw new Error("fixture_refund_exceeds_payment");
        const record: RefundRecord = {
          reference, paymentReference: command.paymentReference,
          amountMinor: command.amountMinor, currency: "usd", state: "pending",
        };
        this.refunds.set(reference, record);
        this.obligations.set(command.obligationId, { command: structuredClone(command), reference });
        return record;
      }, { ...ZERO_USAGE });
    } catch (error) { return failed(error instanceof Error && error.message === "fixture_refund_obligation_conflict" ? "idempotency_conflict" : "rejected"); }
  }

  async getRefund(reference: string): Promise<ProviderOutcome<RefundRecord>> {
    const value = this.refunds.get(reference);
    return value ? { status: "accepted", reference, value: structuredClone(value), usage: { ...ZERO_USAGE }, replayed: true } : failed("not_found");
  }

  async reconcileRefund(command: RefundCommand): Promise<ProviderOutcome<RefundRecord>> {
    const existing = this.obligations.get(command.obligationId);
    if (!existing) return failed("not_found");
    if (canonicalJson(existing.command) !== canonicalJson(command)) return failed("idempotency_conflict");
    return this.getRefund(existing.reference);
  }

  setRefundState(reference: string, state: RefundRecord["state"]): void {
    const refund = this.refunds.get(reference);
    if (!refund) throw new Error("fixture_refund_missing");
    refund.state = state;
  }

  async verifyWebhook(rawBody: string, signature: string, nowMs: number): Promise<VerifiedPaymentEvent | null> {
    if (!await verifyWebhookSignature(rawBody, signature, this.configuration.signingSecret, nowMs)) return null;
    try {
      const event = JSON.parse(rawBody) as VerifiedPaymentEvent;
      if (!validActionKey(event.id) || !["checkout.paid", "checkout.expired", "refund.updated"].includes(event.kind)) return null;
      if (event.kind === "refund.updated") {
        const authoritative = event.refund && this.refunds.get(event.refund.reference);
        if (!authoritative || canonicalJson(event.refund) !== canonicalJson(authoritative)) return null;
        return { id: event.id, kind: event.kind, refund: structuredClone(authoritative) };
      }
      const authoritative = event.checkout && this.checkouts.get(event.checkout.reference);
      if (!authoritative || canonicalJson(event.checkout) !== canonicalJson(authoritative)
        || (event.kind === "checkout.paid" ? authoritative.state !== "paid" : authoritative.state !== "expired")) return null;
      return { id: event.id, kind: event.kind, checkout: structuredClone(authoritative) };
    } catch { return null; }
  }
}
