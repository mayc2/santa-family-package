export type IdentityAudience = "adult" | "viewer";
export type CapabilityPurpose = "helper" | "viewer";
export type IdentityRole = "purchaser" | "checkout" | "helper" | "viewer";

interface SessionPrincipalBase {
  readonly sessionId: string;
  readonly expiresAt: number;
}

export type IdentityPrincipal =
  | (SessionPrincipalBase & { readonly role: "purchaser"; readonly buyerRef: string })
  | (SessionPrincipalBase & { readonly role: "checkout"; readonly orderId: string })
  | (SessionPrincipalBase & { readonly role: "helper" | "viewer"; readonly orderId: string; readonly capabilityId: string });

/** Transport credentials: set the token in a host-only HttpOnly cookie, never a URL. */
export interface SessionGrant {
  readonly token: string;
  readonly csrfToken: string;
  readonly principal: IdentityPrincipal;
  readonly expiresAt: number;
}

export interface OtpMailTransport {
  readonly mode: "synthetic" | "approved";
  sendOtp(message: {
    readonly email: string;
    readonly code: string;
    readonly challengeId: string;
    readonly expiresAt: number;
  }): Promise<void>;
}

export interface IdentityPolicy {
  readonly otpTtlMs: number;
  readonly otpMaxAttempts: number;
  readonly requestWindowMs: number;
  readonly requestsPerIdentity: number;
  readonly requestsPerClient: number;
  readonly requestsGlobal: number;
  readonly verifyWindowMs: number;
  readonly verifiesPerIdentity: number;
  readonly verifiesPerClient: number;
  readonly verifiesGlobal: number;
  readonly sessionAbsoluteMs: number;
  readonly sessionIdleMs: number;
  readonly checkoutAbsoluteMs: number;
  readonly helperAbsoluteMs: number;
  readonly viewerAbsoluteMs: number;
  readonly helperCapabilityMs: number;
  readonly viewerCapabilityMs: number;
  readonly redeemWindowMs: number;
  readonly redeemsPerCapability: number;
  readonly redeemsPerClient: number;
  readonly redeemsGlobal: number;
  readonly viewerMaxRedemptions: number;
}

/** Illustrative local limits only; production must supply its own complete policy. */
export const SYNTHETIC_IDENTITY_POLICY: IdentityPolicy = Object.freeze({
  otpTtlMs: 10 * 60_000,
  otpMaxAttempts: 5,
  requestWindowMs: 60 * 60_000,
  requestsPerIdentity: 5,
  requestsPerClient: 20,
  requestsGlobal: 500,
  verifyWindowMs: 60 * 60_000,
  verifiesPerIdentity: 20,
  verifiesPerClient: 100,
  verifiesGlobal: 5_000,
  sessionAbsoluteMs: 24 * 60 * 60_000,
  sessionIdleMs: 60 * 60_000,
  checkoutAbsoluteMs: 60 * 60_000,
  helperAbsoluteMs: 12 * 60 * 60_000,
  viewerAbsoluteMs: 60 * 60_000,
  helperCapabilityMs: 24 * 60 * 60_000,
  viewerCapabilityMs: 24 * 60 * 60_000,
  redeemWindowMs: 60_000,
  redeemsPerCapability: 10,
  redeemsPerClient: 20,
  redeemsGlobal: 1_000,
  viewerMaxRedemptions: 100,
});

export type IdentityEvent = Readonly<{
  stage: "otp.request" | "otp.verify" | "session.authenticate" | "session.revoke" | "capability.create" | "capability.redeem" | "capability.revoke";
  outcome: "accepted" | "denied" | "unavailable";
}>;

export interface IdentityOptions {
  readonly db: D1Database;
  /** Exactly 32 random secret bytes encoded as 64 hex characters; provision out of band. */
  readonly pepper: string;
  readonly mode: "synthetic" | "production";
  readonly origins: Readonly<{ adult: string; viewer: string }>;
  readonly mail: OtpMailTransport;
  readonly policy?: IdentityPolicy;
  readonly clock?: () => number;
  /** Trusted server lookup: a paid entitlement or approved adult invitation must exist. */
  readonly otpEligibility: (buyerRef: string) => Promise<boolean>;
  readonly orderOwnership: (orderId: string, buyerRef: string) => Promise<boolean>;
  readonly telemetry?: (event: IdentityEvent) => void;
}

export interface MutationCredentials {
  readonly token: string;
  readonly csrfToken: string | null;
  readonly origin: string | null;
  readonly method: string;
  readonly audience: IdentityAudience;
}

export interface CapabilityGrant {
  readonly capabilityId: string;
  readonly token: string;
  readonly purpose: CapabilityPurpose;
  readonly expiresAt: number;
}

export type OrderAction = "read" | "personalize" | "delegate" | "view" | "refund" | "revoke_sharing";

/** Use only a principal returned by authenticated identity code, never a request body. */
export function canAccessOrder(
  principal: IdentityPrincipal,
  order: Readonly<{ id: string; buyerRef: string }>,
  action: OrderAction,
): boolean {
  if (!["read", "personalize", "delegate", "view", "refund", "revoke_sharing"].includes(action)) return false;
  if (principal.role === "purchaser") return principal.buyerRef === order.buyerRef;
  if (principal.orderId !== order.id) return false;
  if (principal.role === "checkout") return action !== "refund";
  if (principal.role === "helper") return action === "read" || action === "personalize" || action === "view";
  return action === "view";
}
