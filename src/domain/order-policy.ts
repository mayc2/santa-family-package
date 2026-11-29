import type { FamilyChecklist, OrderPolicy } from "./order-types";

export function requireSafeInteger(value: number, label: string, minimum = 0): void {
  if (!Number.isSafeInteger(value) || value < minimum) throw new Error(`Invalid ${label}`);
}
export function requireReference(value: string, label: string): void {
  if (typeof value !== "string" || !/^[A-Za-z0-9][A-Za-z0-9_.:-]{0,127}$/.test(value)) throw new Error(`Invalid ${label}`);
}
export function requireDigest(value: string): void {
  if (typeof value !== "string" || !/^[a-f0-9]{64}$/.test(value)) throw new Error("Invalid digest");
}
export function validatePolicy(policy: OrderPolicy): OrderPolicy {
  requireReference(policy.version, "policy version");
  for (const key of ["amountMinor", "maxChildren", "productionWindowMs", "correctionWindowMs", "maxCorrections", "accessWindowMs", "maxProductionCostMicros", "maxAttemptsPerAction"] as const) requireSafeInteger(policy[key], key);
  requireSafeInteger(policy.amountMinor, "amount", 1);
  requireSafeInteger(policy.productionWindowMs, "production window", 1);
  requireSafeInteger(policy.accessWindowMs, "access window", 1);
  requireSafeInteger(policy.maxAttemptsPerAction, "attempt cap", 1);
  if (!/^[A-Z]{3}$/.test(policy.currency) || policy.maxChildren < 1 || policy.maxChildren > 4 || policy.maxCorrections > 1) {
    throw new Error("Invalid policy");
  }
  return { ...policy };
}

/** Closed input schema: unknown fields and unbounded child content are rejected. */
export function validateChecklist(value: FamilyChecklist): FamilyChecklist {
  if (!value || Object.keys(value).some((key) => key !== "children") || !Array.isArray(value.children)
      || value.children.length < 1 || value.children.length > 4) throw new Error("Invalid checklist");
  const limits: Record<string, number> = { displayName: 60, pronunciationHint: 80, interest: 160, achievement: 160, letter: 1000 };
  const children = value.children.map((child) => {
    if (!child || typeof child !== "object") throw new Error("Invalid child details");
    for (const [key, content] of Object.entries(child)) {
      if (key === "ageBand") {
        if (!["under_5", "5_7", "8_10", "11_plus"].includes(String(content))) throw new Error("Invalid age band");
      } else if (!Object.hasOwn(limits, key) || typeof content !== "string" || [...content].length > limits[key]!
          || /[\u0000-\u0008\u000B\u000C\u000E-\u001F]/.test(content)) throw new Error("Invalid child details");
    }
    if (typeof child.displayName !== "string" || child.displayName.trim().length === 0) throw new Error("Invalid display name");
    return { ...child, displayName: child.displayName.trim() };
  });
  const result = { children };
  if (new TextEncoder().encode(JSON.stringify(result)).length > 24_000) throw new Error("Checklist too large");
  return result;
}

export function canonicalJson(value: unknown): string {
  if (value === null || typeof value !== "object") return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(",")}]`;
  return `{${Object.entries(value).sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0)
    .filter(([, item]) => item !== undefined).map(([key, item]) => `${JSON.stringify(key)}:${canonicalJson(item)}`).join(",")}}`;
}
export async function digest(value: string): Promise<string> {
  const bytes = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(value));
  return [...new Uint8Array(bytes)].map((byte) => byte.toString(16).padStart(2, "0")).join("");
}
