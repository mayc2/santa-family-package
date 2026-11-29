export interface VerifiedOperatorAssertion {
  readonly subject: string;
  readonly issuer: string;
  readonly audience: string;
  readonly expiresAt: number;
  readonly mfaVerified: boolean;
}

/** Must verify signature, trusted keys, issuer, audience, time claims, and actual MFA evidence. */
export interface OperatorAssertionVerifier {
  readonly mode: "synthetic" | "approved";
  verify(assertion: string): Promise<VerifiedOperatorAssertion | null>;
}

export interface OperatorPolicy {
  readonly mode: "synthetic" | "production";
  readonly issuer: string;
  readonly audience: string;
  readonly allowedSubjects: readonly string[];
}

/**
 * Separate from customer sessions. No verifier means no operator authority.
 * This verifies identity only: operator mutation routes additionally require their
 * own same-origin/CSRF protection, audited action scope, and resource checks.
 */
export async function verifyOperatorPrincipal(
  assertion: string,
  verifier: OperatorAssertionVerifier | undefined,
  policy: OperatorPolicy,
  observedAt: number,
): Promise<{ role: "operator"; subject: string } | null> {
  if (!verifier || (policy.mode === "production" && verifier.mode !== "approved") || !assertion || assertion.length > 16_384
    || !Number.isSafeInteger(observedAt) || observedAt < 0) return null;
  let verified: VerifiedOperatorAssertion | null;
  try { verified = await verifier.verify(assertion); } catch { return null; }
  if (!verified || verified.issuer !== policy.issuer || verified.audience !== policy.audience
    || verified.mfaVerified !== true || !Number.isSafeInteger(verified.expiresAt) || verified.expiresAt <= observedAt
    || !policy.allowedSubjects.includes(verified.subject)) return null;
  return { role: "operator", subject: verified.subject };
}
