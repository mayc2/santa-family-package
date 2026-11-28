/**
 * Durable timing facts for one submitted revision, never an entire order.
 *
 * `completeReadyAt` is the recorded time at which the entire revision's manifest
 * passed verification and became accessible. A provider response, partial asset,
 * email, or telemetry span must not be supplied as readiness evidence.
 *
 * All timestamps are non-negative, safe integer UTC milliseconds since the Unix
 * epoch. Null means the durable fact does not exist, not that its value is unknown.
 * Callers must supply a coherent snapshot and preserve accepted timestamps as
 * immutable facts. This classifier neither reads storage nor enforces immutability.
 */
export interface DeliveryWindowFacts {
  readonly payment: "unpaid" | "paid";
  readonly submittedAt: number | null;
  readonly deadlineAt: number | null;
  readonly completeReadyAt: number | null;
}

export type DeliveryWindowReviewReason =
  | "invalid_payment_state"
  | "invalid_observed_at"
  | "invalid_submitted_at"
  | "invalid_deadline_at"
  | "invalid_complete_ready_at"
  | "unpaid_with_production_facts"
  | "incomplete_submission_facts"
  | "ready_without_submission"
  | "deadline_not_after_submission"
  | "submission_after_observation"
  | "readiness_before_submission"
  | "readiness_after_observation";

export type DeliveryWindowResult =
  | { readonly status: "unpaid" }
  | { readonly status: "paid_unfinished" }
  | { readonly status: "within_window" }
  | { readonly status: "ready_on_time" }
  | { readonly status: "missed_deadline" }
  | { readonly status: "review"; readonly reason: DeliveryWindowReviewReason };

function isTimestamp(value: unknown): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0;
}

function isNullableTimestamp(value: unknown): value is number | null {
  return value === null || isTimestamp(value);
}

/**
 * Classify a single revision from durable facts at an explicit observation time.
 *
 * Boundary rules:
 * - An unfinished paid checklist has no delivery window or inactivity refund.
 * - An accepted deadline must be strictly later than submission.
 * - Complete readiness at or before the deadline is on time.
 * - With no ready fact, the window includes the deadline itself; it is missed
 *   only when observedAtMs > deadlineAt (the first later integer millisecond).
 * - Complete readiness after the deadline remains late at every later observation.
 * - Invalid, missing, future, or inconsistent facts require review.
 *
 * This is timing classification, not a refund authorization. The future financial
 * verifier must separately check paid access, policy, durable obligations, earlier
 * credits, disputes, and guarded concurrent transitions. In particular, another
 * snapshot must never be used to erase an already persisted refund obligation.
 * No clock, provider, storage, or telemetry dependency is consulted here.
 */
export function classifyDeliveryWindow(
  facts: DeliveryWindowFacts,
  observedAtMs: number,
): DeliveryWindowResult {
  if (facts.payment !== "unpaid" && facts.payment !== "paid") {
    return { status: "review", reason: "invalid_payment_state" };
  }
  if (!isTimestamp(observedAtMs)) {
    return { status: "review", reason: "invalid_observed_at" };
  }
  if (!isNullableTimestamp(facts.submittedAt)) {
    return { status: "review", reason: "invalid_submitted_at" };
  }
  if (!isNullableTimestamp(facts.deadlineAt)) {
    return { status: "review", reason: "invalid_deadline_at" };
  }
  if (!isNullableTimestamp(facts.completeReadyAt)) {
    return { status: "review", reason: "invalid_complete_ready_at" };
  }

  const { submittedAt, deadlineAt, completeReadyAt } = facts;

  if (facts.payment === "unpaid") {
    if (submittedAt !== null || deadlineAt !== null || completeReadyAt !== null) {
      return { status: "review", reason: "unpaid_with_production_facts" };
    }
    return { status: "unpaid" };
  }

  if (submittedAt === null && deadlineAt === null) {
    if (completeReadyAt !== null) {
      return { status: "review", reason: "ready_without_submission" };
    }
    return { status: "paid_unfinished" };
  }
  if (submittedAt === null || deadlineAt === null) {
    return { status: "review", reason: "incomplete_submission_facts" };
  }
  if (deadlineAt <= submittedAt) {
    return { status: "review", reason: "deadline_not_after_submission" };
  }
  if (submittedAt > observedAtMs) {
    return { status: "review", reason: "submission_after_observation" };
  }

  if (completeReadyAt !== null) {
    if (completeReadyAt < submittedAt) {
      return { status: "review", reason: "readiness_before_submission" };
    }
    if (completeReadyAt > observedAtMs) {
      return { status: "review", reason: "readiness_after_observation" };
    }
    return {
      status: completeReadyAt <= deadlineAt ? "ready_on_time" : "missed_deadline",
    };
  }

  return { status: observedAtMs > deadlineAt ? "missed_deadline" : "within_window" };
}
