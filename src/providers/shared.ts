import type { ProductionScope, ProviderFailureCode, ProviderOutcome, ProviderUsage } from "./contracts";

export const ZERO_USAGE: ProviderUsage = Object.freeze({
  units: 0, unit: "request", costUsdMicros: 0, certainty: "known",
});

export function failed<T>(code: ProviderFailureCode, retryable = false, usage = ZERO_USAGE): ProviderOutcome<T> {
  return { status: "failed", code, retryable, usage: { ...usage } };
}

export function validActionKey(value: string): boolean {
  return /^[A-Za-z0-9][A-Za-z0-9._:/-]{0,159}$/.test(value);
}

export function validScope(scope: ProductionScope): boolean {
  const opaque = /^[A-Za-z0-9][A-Za-z0-9_-]{0,127}$/;
  return opaque.test(scope.orderId) && opaque.test(scope.revisionId)
    && Number.isInteger(scope.slot) && scope.slot >= 1 && scope.slot <= 4;
}

export async function sha256(bytes: Uint8Array | string): Promise<string> {
  const input = typeof bytes === "string" ? new TextEncoder().encode(bytes) : Uint8Array.from(bytes);
  const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", input));
  return Array.from(digest, (byte) => byte.toString(16).padStart(2, "0")).join("");
}

export function canonicalJson(value: unknown): string {
  if (value === null || typeof value !== "object") return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(",")}]`;
  const object = value as Record<string, unknown>;
  return `{${Object.keys(object).sort().map((key) => `${JSON.stringify(key)}:${canonicalJson(object[key])}`).join(",")}}`;
}
