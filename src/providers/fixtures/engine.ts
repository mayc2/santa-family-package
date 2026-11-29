import type { ProviderOutcome, ProviderUsage } from "../contracts";
import { canonicalJson, failed, sha256, validActionKey, ZERO_USAGE } from "../shared";

export type FixtureFault = "reject" | "rate_limit" | "timeout_before_acceptance" | "timeout_after_acceptance";

interface StoredEffect<T> {
  fingerprint: string;
  reference: string;
  value: T;
}

/** In-memory fault control for synthetic tests; never a financial ledger. */
export class FixtureEngine<T> {
  private readonly effects = new Map<string, StoredEffect<T>>();
  private readonly locks = new Map<string, Promise<void>>();
  private requests = 0;
  private billedCostUsdMicros = 0;
  private readonly faults: FixtureFault[];

  constructor(private readonly prefix: string, faults: readonly FixtureFault[] = []) {
    this.faults = [...faults];
  }

  inspect(): { requests: number; effects: number; billedCostUsdMicros: number } {
    return { requests: this.requests, effects: this.effects.size, billedCostUsdMicros: this.billedCostUsdMicros };
  }

  async reconcile(key: string): Promise<ProviderOutcome<T>> {
    await this.locks.get(key);
    const stored = this.effects.get(key);
    if (!stored) return failed("not_found");
    return { status: "accepted", reference: stored.reference, value: structuredClone(stored.value), usage: { ...ZERO_USAGE }, replayed: true };
  }

  async execute(key: string, input: unknown, produce: () => Promise<T> | T, usage: ProviderUsage): Promise<ProviderOutcome<T>> {
    if (!validActionKey(key)) return failed("invalid_request");
    const previous = this.locks.get(key) ?? Promise.resolve();
    let release!: () => void;
    const next = new Promise<void>((resolve) => { release = resolve; });
    this.locks.set(key, next);
    await previous;
    try {
      this.requests += 1;
      const fingerprint = await sha256(canonicalJson(input));
      const existing = this.effects.get(key);
      if (existing) {
        if (existing.fingerprint !== fingerprint) return failed("idempotency_conflict");
        return { status: "accepted", reference: existing.reference, value: structuredClone(existing.value), usage: { ...ZERO_USAGE }, replayed: true };
      }
      const fault = this.faults.shift();
      if (fault === "reject") return failed("rejected");
      if (fault === "rate_limit") return failed("rate_limited", true);
      if (fault === "timeout_before_acceptance") {
        return { status: "unknown", code: "timeout", reconcileRequired: true, usage: { ...usage, certainty: "upper_bound" } };
      }
      const reference = `${this.prefix}_${(await sha256(key)).slice(0, 24)}`;
      const value = await produce();
      this.effects.set(key, { fingerprint, reference, value: structuredClone(value) });
      this.billedCostUsdMicros += usage.costUsdMicros;
      if (fault === "timeout_after_acceptance") {
        return { status: "unknown", code: "timeout", reference, reconcileRequired: true, usage: { ...usage, certainty: "upper_bound" } };
      }
      return { status: "accepted", reference, value: structuredClone(value), usage: { ...usage }, replayed: false };
    } finally {
      release();
      if (this.locks.get(key) === next) this.locks.delete(key);
    }
  }
}
