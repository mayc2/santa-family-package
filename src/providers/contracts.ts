export type ChildSlot = 1 | 2 | 3 | 4;

export interface ChildPersonalization {
  slot: ChildSlot;
  displayName: string;
  ageBand?: "under-5" | "5-7" | "8-10" | "11-plus";
  pronunciationHint?: string;
  interest?: string;
  achievement?: string;
  pastedLetter?: string;
}

export interface FamilyPersonalization {
  version: 1;
  children: ChildPersonalization[];
}

export interface GeneratedChildText {
  slot: ChildSlot;
  displayName: string;
  letter: string;
  audioScript: string;
}

export interface ProductionScope {
  orderId: string;
  revisionId: string;
  slot: ChildSlot;
}

export interface ProviderUsage {
  units: number;
  unit: "request" | "character" | "token" | "byte";
  costUsdMicros: number;
  certainty: "known" | "upper_bound" | "unpriced";
}

export type ProviderFailureCode =
  | "not_configured" | "invalid_request" | "idempotency_conflict" | "unavailable"
  | "rate_limited" | "rejected" | "invalid_output" | "not_found" | "timeout";

export type ProviderOutcome<T> =
  | { status: "accepted"; reference: string; value: T; usage: ProviderUsage; replayed: boolean }
  | { status: "failed"; code: ProviderFailureCode; retryable: boolean; usage: ProviderUsage }
  | { status: "unknown"; code: "timeout" | "response_unverified"; reference?: string; reconcileRequired: true; usage: ProviderUsage };

export interface CheckoutCommand {
  attemptId: string;
  orderId?: string;
  purchaserEmail: string;
  idempotencyKey: string;
}

export interface CheckoutRecord {
  reference: string;
  attemptId?: string;
  offerVersion?: string;
  url: string;
  amountMinor: number;
  currency: "usd";
  state: "open" | "paid" | "expired";
  paymentReference?: string;
}

export interface RefundCommand {
  obligationId: string;
  paymentReference: string;
  amountMinor: number;
  currency: "usd";
  idempotencyKey: string;
}

export interface RefundRecord {
  reference: string;
  paymentReference: string;
  amountMinor: number;
  currency: "usd";
  state: "pending" | "succeeded" | "failed";
}

export interface VerifiedPaymentEvent {
  id: string;
  occurredAt?: number;
  kind: "checkout.paid" | "checkout.expired" | "refund.updated" | "dispute.updated";
  checkout?: CheckoutRecord;
  refund?: RefundRecord;
  dispute?: { reference: string; paymentReference: string; state: "open" | "won" | "lost" };
}

export interface PaymentProvider {
  createCheckout(command: CheckoutCommand): Promise<ProviderOutcome<CheckoutRecord>>;
  getCheckout(reference: string): Promise<ProviderOutcome<CheckoutRecord>>;
  refund(command: RefundCommand): Promise<ProviderOutcome<RefundRecord>>;
  getRefund(reference: string): Promise<ProviderOutcome<RefundRecord>>;
  reconcileRefund(command: RefundCommand): Promise<ProviderOutcome<RefundRecord>>;
  verifyWebhook(rawBody: string, signature: string, nowMs: number): Promise<VerifiedPaymentEvent | null>;
}

export interface NotificationCommand {
  idempotencyKey: string;
  recipientId: string;
  purpose: "access" | "ready" | "refund" | "reminder" | "retention_notice" | "access_expiry" | "otp";
  otpCode?: string;
}

export interface EmailProvider {
  send(command: NotificationCommand): Promise<ProviderOutcome<{ state: "accepted" }>>;
}

export interface TextCommand {
  scope: ProductionScope;
  idempotencyKey: string;
  child: ChildPersonalization;
}

export interface TextProvider {
  generate(command: TextCommand): Promise<ProviderOutcome<GeneratedChildText>>;
  reconcile?(idempotencyKey: string): Promise<ProviderOutcome<GeneratedChildText>>;
}

export interface SpeechCommand {
  scope: ProductionScope;
  idempotencyKey: string;
  script: string;
}

export interface AudioArtifact {
  bytes: Uint8Array;
  contentType: "audio/mpeg" | "audio/wav";
  durationSeconds: number;
  provenance: "provider" | "synthetic-fixture";
}

export interface SpeechProvider {
  synthesize(command: SpeechCommand): Promise<ProviderOutcome<AudioArtifact>>;
  reconcile?(idempotencyKey: string): Promise<ProviderOutcome<AudioArtifact>>;
}

export type ArtifactKind = "letter" | "certificate" | "audio";

export interface ArtifactRecord {
  scope: ProductionScope;
  kind: ArtifactKind;
  key: string;
  contentType: "application/pdf" | "audio/mpeg" | "audio/wav";
  size: number;
  sha256: string;
  provenance: "rendered" | "provider" | "synthetic-fixture";
}

export interface PutArtifactCommand {
  scope: ProductionScope;
  kind: ArtifactKind;
  idempotencyKey: string;
  bytes: Uint8Array;
  contentType: ArtifactRecord["contentType"];
  provenance: ArtifactRecord["provenance"];
}

export interface ArtifactProvider {
  put(command: PutArtifactCommand): Promise<ProviderOutcome<ArtifactRecord>>;
  get(key: string): Promise<{ record: ArtifactRecord; bytes: Uint8Array } | null>;
  remove(key: string): Promise<void>;
}
