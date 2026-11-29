import type { ActionRecord, CheckoutRecord, OrderRecord, ProviderAttemptRecord, RefundRecord, RevisionRecord } from "../domain/order-types";
import type { OrderLedger } from "../storage/order-ledger";

export type NotificationPurpose = "access" | "ready" | "refund" | "reminder" | "retention_notice" | "access_expiry";
export type NotificationResolution =
  | { readonly state: "accepted"; readonly providerRef: string }
  | { readonly state: "failed"; readonly retryable: boolean }
  | { readonly state: "unknown"; readonly providerRef?: string };
export type RefundResolution =
  | { readonly state: "clear"; readonly creditedMinor: number; readonly disputeOpen: boolean }
  | { readonly state: "pending" | "succeeded" | "failed"; readonly providerRef?: string; readonly creditedMinor: number }
  | { readonly state: "unknown" };
export type ProviderResolution =
  | { readonly state: "succeeded" | "failed"; readonly providerRef?: string; readonly outputRef?: string; readonly actualCostMicros?: number }
  | { readonly state: "unknown" };
export type CheckoutResolution =
  | { readonly state: "open" | "unknown" }
  | { readonly state: "expired"; readonly sessionRef: string }
  | { readonly state: "paid"; readonly provider: string; readonly eventId: string; readonly eventHash: string; readonly sessionRef: string;
      readonly paymentRef: string; readonly amountMinor: number; readonly currency: string; readonly paidAt: number };

/** Injected capabilities only. An omitted optional capability leaves an explicit pending obligation. */
export interface OperationsPorts {
  dispatch(revision: RevisionRecord): Promise<void>;
  inspectWorkflow(revision: RevisionRecord): Promise<"missing" | "running" | "waiting" | "complete" | "errored" | "unknown">;
  restartWorkflowAfterReconciliation(revision: RevisionRecord): Promise<void>;
  reconcileProviderAttempt(attempt: ProviderAttemptRecord): Promise<ProviderResolution>;
  reconcileRefund(refund: RefundRecord): Promise<RefundResolution>;
  inspectExternalCredits(order: OrderRecord): Promise<{state: "verified"; creditedMinor: number; disputeState: OrderRecord["disputeState"]} | {state: "unknown"}>;
  executeRefund(refund: RefundRecord): Promise<Exclude<RefundResolution, {state: "clear"}>>;
  inspectCheckout(checkout: Pick<CheckoutRecord, "attemptKey" | "orderId" | "sessionRef" | "status" | "updatedAt">): Promise<CheckoutResolution>;
  sendNotification(input: {orderId: string; buyerRef: string; purpose: NotificationPurpose; actionKey: string}): Promise<NotificationResolution>;
  reconcileNotification?(input: {action: ActionRecord; providerRef: string | null}): Promise<NotificationResolution>;
  alert?(input: {code: OperationsAlertCode; count: number}): Promise<void>;
  revokeOrderAccess(orderId: string): Promise<void>;
  invalidateRestoredAuthority(): Promise<void>;
  reconcileExternalMoneyBeforeRestore(): Promise<{complete: boolean}>;
  isTrafficFrozen(): Promise<boolean>;
}
export interface OperationsPolicy {
  readonly passLeaseMs: number;
  readonly actionLeaseMs: number;
  readonly reconcileDelayMs: number;
  readonly notificationRetryMs: number;
  readonly maxNotificationAttempts: number;
  readonly maxRefundAttempts: number;
  readonly maxWorkflowRestarts: number;
  readonly reminderOffsetsMs: readonly [number, number];
  readonly draftRetentionMs: number;
  readonly draftNoticeMs: number;
  readonly accessExpiryNoticeMs: number;
  readonly failedContentRetentionMs: number;
  readonly objectPageSize: number;
}
export type OperationsAlertCode = "reconciliation_unavailable" | "refund_uncertain" | "refund_failed" | "financial_review_required" | "dispatch_stalled" | "notification_unavailable" | "retention_overdue" | "deletion_uncertain" | "restore_blocked";
export type OperationsStage = "money" | "deadline" | "provider" | "refund" | "checkout" | "dispatch" | "notification" | "retention" | "report" | "restore";
export interface OperationsOptions {
  readonly db: D1Database;
  readonly assets: R2Bucket;
  readonly ledger: OrderLedger;
  readonly clock: () => number;
  readonly policy: OperationsPolicy;
  readonly ports: OperationsPorts;
  readonly observe?: (event: {stage: OperationsStage; outcome: "complete" | "pending" | "failed"; count: number}) => void;
}
export interface PassResult {
  readonly status: "complete" | "busy" | "frozen" | "failed";
  readonly processed: Readonly<Partial<Record<OperationsStage, number>>>;
}
export interface DeletionTombstone {
  readonly version: 1;
  readonly deletionId: string;
  readonly orderId: string;
  readonly scope: "draft" | "content";
  readonly draftVersion: number | null;
  readonly generation: number;
  readonly createdAt: number;
}
export interface DailyReport {
  readonly calculationVersion: 1;
  readonly dayUtc: string;
  readonly generatedAt: number;
  readonly watermark: number;
  readonly payments: {count: number; collectedMinor: number; currency: string}[];
  readonly refunds: {state: string; count: number; amountMinor: number; currency: string}[];
  readonly completedRefunds: {count: number; amountMinor: number; currency: string}[];
  readonly credits: {state: "partial" | "full"; count: number; creditedMinor: number; currency: string; financialReviewCount: number}[];
  readonly funnel: {submitted: number; ready: number; late: number; meanReadyMs: number | null; maxReadyMs: number | null};
  readonly obligations: {currency: string; unfinishedPaid: number; activeProduction: number; reservedCostMicros: number; pendingRefundMinor: number}[];
  readonly disputes: {state: string; count: number; amountMinor: number; currency: string}[];
  readonly costs: {knownCostMicros: number; unpricedUpperBoundMicros: number; unpricedAttempts:number; unresolvedAttempts: number; failedAttempts: number};
  readonly notifications: {purpose: string; state: string; count: number}[];
  readonly health: {pendingActions: number; unknownActions: number; activeDeletions: number; deliveryChecksUnknown:number; deliveryChecksReviewRequired:number; heartbeatCompletedAt: number | null; oldestProductionAgeMs: number | null};
  readonly capacity: {salesPaused: number; maxOpenOrders: number; openReservations: number; maxReservedCostMicros: number; reservedCostMicros: number} | null;
  readonly alerts: {code: OperationsAlertCode; occurrences: number}[];
  readonly recordedCosts: RecordedCostCategory[];
  readonly contribution: {status: "available" | "unavailable"; cashContributionUsdMicros: number | null; reasons: readonly string[]};
  readonly limitations: readonly string[];
}
export type OrderSummary = Pick<OrderRecord, "id" | "buyerRef" | "paymentState" | "personalizationState" | "contentState" | "initialReadyAt" | "policy">;

export type CostCategory = "processor_fee" | "infrastructure" | "acquisition" | "other";
export interface CostEntryInput {
  readonly entryId: string;
  readonly dayUtc: string;
  readonly category: CostCategory;
  readonly amountMinorUsd: number;
  readonly evidenceRef: string;
  readonly actorHash: string;
  readonly attestCategoryComplete: boolean;
}
export type CostEntryResult = {status: "applied" | "duplicate"; entryId: string; categoryState: "reconciled" | "unreconciled"}
  | {status: "rejected"; reason: "cost_entry_conflict"};
export interface RecordedCostCategory {
  readonly category: CostCategory;
  readonly currency: "USD";
  readonly state: "absent" | "unreconciled" | "reconciled";
  readonly amountMinorUsd: number | null;
  readonly entryCount: number;
}
