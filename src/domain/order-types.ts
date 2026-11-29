export type OrderId = string;
export type BuyerRef = string;
export type RevisionPurpose = "initial" | "correction" | "repair";
export type PaymentState = "pending" | "paid" | "failed" | "disputed";
export type RefundState = "none" | "eligible" | "requested" | "pending" | "succeeded" | "failed";
export type FulfillmentState = "not_started" | "queued" | "running" | "ready" | "failed" | "cancelled";
export type ArtifactKind = "letter_pdf" | "certificate_pdf" | "audio_mp3";

export interface OrderPolicy {
  readonly version: string;
  readonly amountMinor: number;
  readonly currency: string;
  readonly maxChildren: number;
  readonly productionWindowMs: number;
  readonly correctionWindowMs: number;
  readonly maxCorrections: number;
  readonly accessWindowMs: number;
  readonly maxProductionCostMicros: number;
  readonly maxAttemptsPerAction: number;
}

export interface ChildChecklist {
  readonly displayName: string;
  readonly ageBand?: "under_5" | "5_7" | "8_10" | "11_plus";
  readonly pronunciationHint?: string;
  readonly interest?: string;
  readonly achievement?: string;
  readonly letter?: string;
}
export interface FamilyChecklist { readonly children: readonly ChildChecklist[]; }

export interface OrderRecord {
  readonly id: OrderId;
  readonly buyerRef: BuyerRef;
  readonly amountMinor: number;
  readonly currency: string;
  readonly policy: OrderPolicy;
  readonly paymentState: PaymentState;
  readonly personalizationState: "not_started" | "draft" | "submitted";
  readonly fulfillmentState: FulfillmentState;
  readonly refundState: RefundState;
  readonly disputeState: "none" | "open" | "won" | "lost";
  readonly paymentRef: string | null;
  readonly paidAt: number | null;
  readonly initialReadyAt: number | null;
  readonly latestRevisionId: string | null;
  readonly activeRevisionId: string | null;
  readonly correctionsUsed: number;
  readonly creditedMinor: number;
  readonly creditState: "none" | "partial" | "full";
  readonly financialReviewRequired: boolean;
  readonly stopBillableAt: number | null;
  readonly deletionGeneration: number;
  readonly contentState: "active" | "deleting" | "deleted";
  readonly createdAt: number;
}
export interface DraftRecord {
  readonly orderId: string;
  readonly version: number;
  readonly payload: FamilyChecklist | null;
  readonly payloadHash: string | null;
  readonly authorityRef: string | null;
  readonly childCount: number | null;
  readonly deletionGeneration: number;
  readonly savedAt: number;
}
export interface RevisionRecord {
  readonly id: string;
  readonly orderId: string;
  readonly sequence: number;
  readonly submissionKey: string;
  readonly purpose: RevisionPurpose;
  readonly sourceDraftVersion: number;
  readonly sourceRevisionId: string | null;
  readonly repairEvidenceRef: string | null;
  readonly payload: FamilyChecklist | null;
  readonly payloadHash: string | null;
  readonly childCount: number;
  readonly authorityRef: string;
  readonly recipeVersion: string;
  readonly workflowId: string;
  readonly submittedAt: number;
  readonly deadlineAt: number;
  readonly readyAt: number | null;
  readonly status: Exclude<FulfillmentState, "not_started">;
  readonly deletionGeneration: number;
  readonly terminalAt: number | null;
}
export interface ActionRecord {
  readonly actionKey: string;
  readonly orderId: string;
  readonly revisionId: string | null;
  readonly kind: "fulfill" | "notify_access" | "notify_ready" | "notify_refund" | "notify_reminder" | "notify_retention" | "notify_expiry" | "refund" | "delete";
  readonly state: "pending" | "leased" | "completed" | "failed" | "unknown" | "cancelled";
  readonly attempts: number;
  readonly availableAt: number;
  readonly leaseToken: string | null;
  readonly leaseUntil: number | null;
}
export interface ProviderAttemptRecord {
  readonly id: string;
  readonly actionKey: string;
  readonly orderId: string;
  readonly revisionId: string;
  readonly attemptNumber: number;
  readonly provider: string;
  readonly providerRef: string | null;
  readonly outputRef: string | null;
  readonly status: "in_flight" | "succeeded" | "failed" | "unknown";
  readonly leaseToken: string;
  readonly leaseUntil: number;
  readonly estimatedCostMicros: number;
  readonly actualCostMicros: number | null;
  readonly deletionGeneration: number;
}
export interface ArtifactRecord {
  readonly revisionId: string;
  readonly childSlot: number;
  readonly kind: ArtifactKind;
  readonly objectKey: string;
  readonly sha256: string;
  readonly byteLength: number;
  readonly mimeType: "application/pdf" | "audio/mpeg";
  readonly verifiedAt: number;
  readonly deletionGeneration: number;
}
export interface RefundRecord {
  readonly orderId: string;
  readonly reason: "deadline_missed" | "setup_access_failure" | "terminal_failure" | "statutory_cancellation";
  readonly evidenceRef: string;
  readonly amountMinor: number;
  readonly currency: string;
  readonly paymentRef: string;
  readonly idempotencyKey: string;
  readonly providerRef: string | null;
  readonly state: Exclude<RefundState, "none">;
  readonly outcomeUnknown: boolean;
  readonly leaseToken: string | null;
  readonly leaseUntil: number | null;
  readonly attempts: number;
  readonly createdAt: number;
  readonly succeededAt: number | null;
}
export interface CheckoutRecord {
  readonly attemptKey: string;
  readonly orderId: string;
  readonly sessionRef: string | null;
  readonly returnNonceHash: string;
  readonly returnClaimToken: string | null;
  readonly returnClaimedAt: number | null;
  readonly reservedCostMicros: number;
  readonly status: "reserved" | "payable" | "paid" | "expired" | "failed";
  readonly capacityReleasedAt: number | null;
  readonly createdAt: number;
  readonly updatedAt: number;
}
export interface DeletionRecord {
  readonly id: string;
  readonly orderId: string;
  readonly scope: "draft" | "content";
  readonly draftVersion: number | null;
  readonly externalManifestRef: string;
  readonly generation: number;
  readonly state: "pending" | "completed";
  readonly createdAt: number;
  readonly completedAt: number | null;
}
export type MutationResult<T> =
  | { readonly status: "applied" | "duplicate"; readonly value: T }
  | { readonly status: "rejected"; readonly reason: string };
