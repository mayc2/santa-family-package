import { IdentityService, type IdentityPolicy, type OtpMailTransport } from "../identity/index";
import { AdultContactStore } from "../identity/contacts";
import { IdentityCrypto } from "../identity/crypto";
import { authorityPolicy, AuthorityEvidenceStore, type AuthorityPolicy } from "../identity/authority";
import { createStripePaymentProvider, type StripePaymentProvider } from "../providers/stripe";
import type { ProviderFetch } from "../providers/http";
import { createEmailProvider } from "../providers/index";
import { loadRuntimeConfiguration, type RuntimeConfiguration } from "../runtime-config";
import { OrderLedger } from "../storage/order-ledger";
import { validatePolicy } from "../domain/order-policy";
import type { ArtifactKind, OrderPolicy, OrderRecord } from "../domain/order-types";
import { HttpError, PRIVATE_HEADERS, sha256 } from "./http";

export interface ServiceOverrides {
  readonly mail?: OtpMailTransport;
  readonly clock?: () => number;
  /** Internal test injection only; never selected by a request/header. */
  readonly paymentFetch?: ProviderFetch;
}

/** Public prototype settings, never an implicit live offer or operating budget. */
export const SYNTHETIC_OFFER: OrderPolicy = Object.freeze({
  version: "synthetic-family-v1",
  amountMinor: 999,
  currency: "USD",
  maxChildren: 4,
  productionWindowMs: 30 * 60_000,
  correctionWindowMs: 7 * 24 * 60 * 60_000,
  maxCorrections: 1,
  accessWindowMs: 90 * 24 * 60 * 60_000,
  maxProductionCostMicros: 1_000_000,
  maxAttemptsPerAction: 3,
});

/** Public local fixture only; unrelated to the identity HMAC key. */
export const SYNTHETIC_CONTACT_ENCRYPTION_KEY = "63d8f2106d398a915a2bc794f1c6de503aa8b02dc40b9f513f97674962d7310e";

export function createContactStore(env: AdultApiEnv, overrides: Pick<ServiceOverrides, "clock"> = {}): AdultContactStore {
  const config = loadRuntimeConfiguration(env);
  const key: unknown = config.mode === "synthetic" ? SYNTHETIC_CONTACT_ENCRYPTION_KEY : Reflect.get(env, "CONTACT_ENCRYPTION_KEY");
  const version: unknown = config.mode === "synthetic" ? "synthetic-contact-v1" : Reflect.get(env, "CONTACT_ENCRYPTION_KEY_VERSION");
  if (typeof key !== "string" || !/^[a-f0-9]{64}$/.test(key) || typeof version !== "string"
    || (config.mode !== "synthetic" && (key === SYNTHETIC_CONTACT_ENCRYPTION_KEY || key === config.identityPepper || /^([a-f0-9])\1+$/.test(key)))) {
    throw new HttpError(503, "contact_configuration_required", "Contact delivery is not configured yet.");
  }
  let previousKeys: { version: string; secret: string }[] = [];
  if (config.mode !== "synthetic" && Reflect.get(env, "CONTACT_PREVIOUS_KEYS") !== undefined) {
    const configured = privateJson<Record<string, string>>(env, "CONTACT_PREVIOUS_KEYS");
    previousKeys = Object.entries(configured).map(([keyVersion, secret]) => ({ version: keyVersion, secret }));
  }
  return new AdultContactStore({ db: env.ORDER_DB, currentKey: { version, secret: key }, previousKeys,
    ...(overrides.clock ? { clock: overrides.clock } : {}) });
}

function privateJson<T>(environment: object, key: string): T {
  const value: unknown = Reflect.get(environment, key);
  if (typeof value !== "string") throw new HttpError(503, "configuration_required", "This service is not configured yet.");
  try {
    const parsed: unknown = JSON.parse(value);
    if (parsed === null || typeof parsed !== "object" || Array.isArray(parsed)) throw new Error("invalid_configuration");
    return parsed as T;
  } catch { throw new HttpError(503, "configuration_required", "This service is not configured yet."); }
}

export function createIdentityService(env: AdultApiEnv, overrides: ServiceOverrides = {}): IdentityService {
  const config = loadRuntimeConfiguration(env);
  return new IdentityService({
    db: env.ORDER_DB, pepper: config.identityPepper,
    mode: config.mode === "synthetic" ? "synthetic" : "production",
    origins: { adult: config.adultOrigin, viewer: config.viewerOrigin },
    ...(overrides.clock ? { clock: overrides.clock } : {}),
    ...(config.mode !== "synthetic" ? { policy: privateJson<IdentityPolicy>(env, "IDENTITY_POLICY") } : {}),
    // Constructing an approved adapter makes no network request. Delivery outages never block an existing session.
    mail: overrides.mail ?? (config.mode === "synthetic"
      ? { mode: "synthetic", async sendOtp() { /* No external delivery in an unconfigured prototype. */ } }
      : { mode: "approved", async sendOtp(message) {
        const provider = createEmailProvider(env, async recipientId => recipientId === message.challengeId ? message.email : null);
        const sent = await provider.send({ recipientId: message.challengeId, idempotencyKey: `otp:${message.challengeId}`, purpose: "otp", otpCode: message.code });
        if (sent.status !== "accepted") throw new Error("otp_delivery_unavailable");
      } }),
    async otpEligibility(buyerRef) {
      return Boolean(await env.ORDER_DB.withSession("first-primary").prepare(
        "SELECT id FROM orders WHERE buyer_ref = ? AND paid_at IS NOT NULL AND payment_ref IS NOT NULL LIMIT 1",
      ).bind(buyerRef).first());
    },
    async orderOwnership(orderId, buyerRef) {
      return Boolean(await env.ORDER_DB.withSession("first-primary").prepare(
        "SELECT id FROM orders WHERE id = ? AND buyer_ref = ?",
      ).bind(orderId, buyerRef).first());
    },
  });
}

export interface AdultServices {
  readonly config: RuntimeConfiguration;
  readonly identity: IdentityService;
  readonly ledger: OrderLedger;
  readonly offer: OrderPolicy;
  readonly now: () => number;
  readonly authority: AuthorityEvidenceStore;
  readonly authorityPolicy: AuthorityPolicy | null;
  readonly checkoutEnabled: boolean;
  readonly payment: () => StripePaymentProvider;
}

export function createAdultServices(env: AdultApiEnv, overrides: ServiceOverrides = {}): AdultServices {
  const config = loadRuntimeConfiguration(env);
  const offer = config.mode === "synthetic" ? SYNTHETIC_OFFER : validatePolicy(privateJson<OrderPolicy>(env, "OFFER_POLICY"));
  const now = overrides.clock ?? Date.now;
  const authority = authorityPolicy(env, config.mode);
  let staging = false;
  if (config.mode === "staging" && Reflect.get(env, "TEST_CHECKOUT_ENABLED") === "true") {
    try {
      const approvals = privateJson<Record<string, unknown>>(env, "STAGING_APPROVALS");
      staging = ["testAccount", "privateAccess", "budget", "resourceIsolation", "syntheticDataOnly"].every(key => approvals[key] === true);
    } catch { /* Missing staging isolation evidence fails closed for new checkout. */ }
  }
  const payment = () => {
    // A payment configuration must identify the exact immutable offer being sold.
    if (offer.currency !== "USD" || Number(Reflect.get(env, "OFFER_AMOUNT_MINOR")) !== offer.amountMinor
      || Reflect.get(env, "OFFER_VERSION") !== offer.version) throw new HttpError(503, "payment_offer_mismatch", "New purchases are not configured yet.");
    try { return createStripePaymentProvider(env, overrides.paymentFetch); }
    catch { throw new HttpError(503, "payment_configuration_required", "Payments are not configured yet."); }
  };
  const checkoutEnabled = config.mode === "synthetic" || (Boolean(authority) && config.providersApproved
    && (config.salesEnabled || staging));
  return { config, offer, identity: createIdentityService(env, overrides), ledger: new OrderLedger(env.ORDER_DB), now,
    authority: new AuthorityEvidenceStore(env.ORDER_DB, now), authorityPolicy: authority, checkoutEnabled, payment };
}

/** Shared ingress budgets run before creating an email mapping or reserving capacity. */
export async function consumeCheckoutBudget(env: AdultApiEnv, services: AdultServices, client: string): Promise<boolean> {
  const policy = services.config.mode === "synthetic" ? {windowMs:60_000,perClient:100,global:1_000}
    : privateJson<{windowMs:number;perClient:number;global:number}>(env,"CHECKOUT_POLICY");
  if (!Number.isSafeInteger(policy.windowMs) || policy.windowMs < 1_000 || policy.windowMs > 24*60*60_000
    || !Number.isSafeInteger(policy.perClient) || policy.perClient < 1 || policy.perClient > 10_000
    || !Number.isSafeInteger(policy.global) || policy.global < policy.perClient || policy.global > 1_000_000) {
    throw new HttpError(503,"checkout_policy_required","New purchases are not configured yet.");
  }
  const now=services.now(); const window=Math.floor(now/policy.windowMs);
  const cryptoKey=new IdentityCrypto(services.config.identityPepper);
  const db=env.ORDER_DB.withSession("first-primary");
  const statements=await Promise.all([client,"global"].map(async (value,index)=>{
    const key=await cryptoKey.hash("checkout-rate",JSON.stringify([index,value,window]));
    return db.prepare(`INSERT INTO identity_rate_limits(bucket_key,count,max_count,expires_at) VALUES (?,1,?,?)
      ON CONFLICT(bucket_key) DO UPDATE SET count=count+1,max_count=MIN(max_count,excluded.max_count)
      WHERE count<MIN(max_count,excluded.max_count)`)
      .bind(key,index===0?policy.perClient:policy.global,(window+1)*policy.windowMs);
  }));
  return (await db.batch(statements)).every(result=>result.meta.changes===1);
}

export function accessExpiresAt(order: OrderRecord): number | null {
  return order.initialReadyAt === null ? null : order.initialReadyAt + order.policy.accessWindowMs;
}

export async function requireAccessiblePackage(env: AdultApiEnv, orderId: string, now: number): Promise<OrderRecord> {
  const ledger = new OrderLedger(env.ORDER_DB);
  const order = await ledger.getOrder(orderId);
  if (!order || !order.activeRevisionId || order.contentState !== "active" || order.initialReadyAt === null) {
    throw new HttpError(404, "package_unavailable", "This package is not available.");
  }
  const expiry = accessExpiresAt(order);
  if (expiry === null || now >= expiry) throw new HttpError(410, "access_expired", "The package access period has ended.");
  const revision = await ledger.getRevision(order.activeRevisionId);
  if (!revision || revision.orderId !== order.id || revision.status !== "ready" || revision.readyAt === null
    || revision.deletionGeneration !== order.deletionGeneration) {
    throw new HttpError(404, "package_unavailable", "This package is not available.");
  }
  return order;
}

function requestedRange(header: string | null, size: number): { start: number; end: number } | null | false {
  if (header === null) return null;
  const match = /^bytes=(\d*)-(\d*)$/.exec(header);
  if (!match || (!match[1] && !match[2])) return false;
  if (!match[1]) {
    const suffix = Number(match[2]);
    if (!Number.isSafeInteger(suffix) || suffix <= 0) return false;
    return { start: Math.max(0, size - suffix), end: size - 1 };
  }
  const start = Number(match[1]);
  const end = match[2] ? Number(match[2]) : size - 1;
  if (!Number.isSafeInteger(start) || !Number.isSafeInteger(end) || start >= size || end < start) return false;
  return { start, end: Math.min(end, size - 1) };
}

/**
 * The caller authenticates a purchaser/helper/viewer and checks its order scope.
 * This helper rechecks the active revision, retention, deletion generation and
 * stored bytes for every GET/HEAD/range. It never accepts an arbitrary object key.
 */
export async function serveAuthorizedAsset(
  request: Request,
  env: AdultApiEnv,
  orderId: string,
  slot: number,
  kind: ArtifactKind,
  now = Date.now(),
): Promise<Response> {
  if (!["GET", "HEAD"].includes(request.method) || !Number.isInteger(slot) || slot < 1 || slot > 4
    || !["letter_pdf", "certificate_pdf", "audio_mp3"].includes(kind)) throw new HttpError(404, "not_found", "This file was not found.");
  const order = await requireAccessiblePackage(env, orderId, now);
  const ledger = new OrderLedger(env.ORDER_DB);
  const records = await ledger.listArtifacts(order.activeRevisionId!);
  const artifact = records.find(item => item.childSlot === slot - 1 && item.kind === kind && item.deletionGeneration === order.deletionGeneration);
  if (!artifact || artifact.byteLength <= 0 || artifact.byteLength > 4 * 1024 * 1024
    || artifact.mimeType !== (kind === "audio_mp3" ? "audio/mpeg" : "application/pdf")) throw new HttpError(404, "asset_unavailable", "This file is not available.");
  const object = await env.PACKAGE_ASSETS.get(artifact.objectKey);
  if (!object || object.size !== artifact.byteLength || object.size > 4 * 1024 * 1024) throw new HttpError(404, "asset_unavailable", "This file is not available.");
  const bytes = new Uint8Array(await object.arrayBuffer());
  if (bytes.length !== artifact.byteLength || await sha256(bytes) !== artifact.sha256) throw new HttpError(503, "asset_unavailable", "This file is temporarily unavailable.");
  // A concurrent deletion must not make an already-buffered result accessible again.
  const current = await requireAccessiblePackage(env, orderId, now);
  if (current.deletionGeneration !== order.deletionGeneration || current.activeRevisionId !== order.activeRevisionId) throw new HttpError(404, "asset_unavailable", "This file is not available.");
  const headers = new Headers(PRIVATE_HEADERS);
  const isAudio = kind === "audio_mp3";
  headers.set("Content-Type", isAudio ? "audio/mpeg" : "application/pdf");
  headers.set("Accept-Ranges", "bytes");
  const label = kind === "letter_pdf" ? "letter" : kind === "certificate_pdf" ? "certificate" : "audio";
  headers.set("Content-Disposition", `${isAudio ? "inline" : "attachment"}; filename="santa-${label}-${slot}.${isAudio ? "mp3" : "pdf"}"`);
  const range = requestedRange(request.headers.get("range"), bytes.length);
  if (range === false) {
    headers.set("Content-Range", `bytes */${bytes.length}`);
    headers.set("Content-Length", "0");
    return new Response(null, { status: 416, headers });
  }
  const responseBytes = range ? bytes.slice(range.start, range.end + 1) : bytes;
  headers.set("Content-Length", String(responseBytes.length));
  if (range) headers.set("Content-Range", `bytes ${range.start}-${range.end}/${bytes.length}`);
  return new Response(request.method === "HEAD" ? null : responseBytes, { status: range ? 206 : 200, headers });
}
