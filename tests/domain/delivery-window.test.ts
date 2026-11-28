import { describe, expect, it } from "vitest";
import {
  classifyDeliveryWindow,
  type DeliveryWindowFacts,
  type DeliveryWindowReviewReason,
} from "../../src/domain/delivery-window";

const SUBMITTED_AT = Date.UTC(2026, 10, 28, 12, 0, 0);
const DEADLINE_AT = SUBMITTED_AT + 30 * 60 * 1_000;
const A_DAY = 24 * 60 * 60 * 1_000;

const unfinished: DeliveryWindowFacts = Object.freeze({
  payment: "paid",
  submittedAt: null,
  deadlineAt: null,
  completeReadyAt: null,
});

const accepted: DeliveryWindowFacts = Object.freeze({
  payment: "paid",
  submittedAt: SUBMITTED_AT,
  deadlineAt: DEADLINE_AT,
  completeReadyAt: null,
});

describe("classifyDeliveryWindow", () => {
  it("does not create a delivery obligation for an unpaid purchase", () => {
    expect(
      classifyDeliveryWindow({ ...unfinished, payment: "unpaid" }, SUBMITTED_AT),
    ).toEqual({ status: "unpaid" });
  });

  it("keeps an unfinished paid entitlement outside the production timer after prolonged inactivity", () => {
    for (const observedAt of [SUBMITTED_AT, SUBMITTED_AT + 365 * A_DAY]) {
      expect(classifyDeliveryWindow(unfinished, observedAt)).toEqual({
        status: "paid_unfinished",
      });
    }
    expect(unfinished.deadlineAt).toBeNull();
  });

  it.each([SUBMITTED_AT, DEADLINE_AT - 1, DEADLINE_AT])(
    "keeps an accepted revision within its inclusive window at %i",
    (observedAt) => {
      expect(classifyDeliveryWindow(accepted, observedAt)).toEqual({
        status: "within_window",
      });
    },
  );

  it("marks an incomplete revision late at the first millisecond after its deadline", () => {
    expect(classifyDeliveryWindow(accepted, DEADLINE_AT + 1)).toEqual({
      status: "missed_deadline",
    });
  });

  it.each([SUBMITTED_AT, DEADLINE_AT - 1, DEADLINE_AT])(
    "keeps verified readiness at %i on time even when inspected much later",
    (completeReadyAt) => {
      const ready = { ...accepted, completeReadyAt };
      expect(classifyDeliveryWindow(ready, completeReadyAt)).toEqual({
        status: "ready_on_time",
      });
      expect(classifyDeliveryWindow(ready, DEADLINE_AT + A_DAY)).toEqual({
        status: "ready_on_time",
      });
    },
  );

  it("cannot erase a missed deadline when a later snapshot records late completion", () => {
    const lateReadyAt = DEADLINE_AT + 1;
    expect(classifyDeliveryWindow(accepted, lateReadyAt)).toEqual({
      status: "missed_deadline",
    });
    const completedLate = Object.freeze({ ...accepted, completeReadyAt: lateReadyAt });
    for (const observedAt of [lateReadyAt, lateReadyAt + A_DAY]) {
      expect(classifyDeliveryWindow(completedLate, observedAt)).toEqual({
        status: "missed_deadline",
      });
    }
  });

  it("uses only the supplied immutable snapshot and observation time on repeated calls", () => {
    const before = { ...accepted };
    const observations = [DEADLINE_AT + 1, SUBMITTED_AT, DEADLINE_AT, DEADLINE_AT + 1];
    expect(observations.map((at) => classifyDeliveryWindow(accepted, at).status)).toEqual([
      "missed_deadline",
      "within_window",
      "within_window",
      "missed_deadline",
    ]);
    expect(accepted).toEqual(before);
  });

  it("compares safe integer timestamps without deadline arithmetic overflow", () => {
    const facts: DeliveryWindowFacts = {
      payment: "paid",
      submittedAt: Number.MAX_SAFE_INTEGER - 2,
      deadlineAt: Number.MAX_SAFE_INTEGER - 1,
      completeReadyAt: null,
    };
    expect(classifyDeliveryWindow(facts, Number.MAX_SAFE_INTEGER)).toEqual({
      status: "missed_deadline",
    });
  });

  it.each<{
    name: string;
    facts: DeliveryWindowFacts;
    observedAt: number;
    reason: DeliveryWindowReviewReason;
  }>([
    {
      name: "unpaid with accepted production facts",
      facts: { ...accepted, payment: "unpaid" },
      observedAt: DEADLINE_AT + 1,
      reason: "unpaid_with_production_facts",
    },
    {
      name: "submission without a deadline",
      facts: { ...accepted, deadlineAt: null },
      observedAt: DEADLINE_AT + 1,
      reason: "incomplete_submission_facts",
    },
    {
      name: "deadline without submission",
      facts: { ...accepted, submittedAt: null },
      observedAt: DEADLINE_AT + 1,
      reason: "incomplete_submission_facts",
    },
    {
      name: "ready without an accepted revision",
      facts: { ...unfinished, completeReadyAt: SUBMITTED_AT },
      observedAt: DEADLINE_AT,
      reason: "ready_without_submission",
    },
    {
      name: "deadline before submission",
      facts: { ...accepted, deadlineAt: SUBMITTED_AT - 1 },
      observedAt: DEADLINE_AT,
      reason: "deadline_not_after_submission",
    },
    {
      name: "zero-length production window",
      facts: { ...accepted, deadlineAt: SUBMITTED_AT },
      observedAt: DEADLINE_AT,
      reason: "deadline_not_after_submission",
    },
    {
      name: "submission from the future",
      facts: accepted,
      observedAt: SUBMITTED_AT - 1,
      reason: "submission_after_observation",
    },
    {
      name: "readiness before submission",
      facts: { ...accepted, completeReadyAt: SUBMITTED_AT - 1 },
      observedAt: DEADLINE_AT,
      reason: "readiness_before_submission",
    },
    {
      name: "readiness not yet observed",
      facts: { ...accepted, completeReadyAt: DEADLINE_AT },
      observedAt: DEADLINE_AT - 1,
      reason: "readiness_after_observation",
    },
  ])("requires review for $name", ({ facts, observedAt, reason }) => {
    expect(classifyDeliveryWindow(facts, observedAt)).toEqual({ status: "review", reason });
  });

  const invalidTimestamps = [Number.NaN, Number.POSITIVE_INFINITY, -1, 0.5, Number.MAX_SAFE_INTEGER + 1];

  it.each(invalidTimestamps)("rejects invalid observation timestamp %s", (observedAt) => {
    expect(classifyDeliveryWindow(accepted, observedAt)).toEqual({
      status: "review",
      reason: "invalid_observed_at",
    });
  });

  it.each([
    ["submittedAt", "invalid_submitted_at"],
    ["deadlineAt", "invalid_deadline_at"],
    ["completeReadyAt", "invalid_complete_ready_at"],
  ] as const)("rejects invalid durable timestamp %s without classifying it as late", (field, reason) => {
    for (const value of invalidTimestamps) {
      expect(
        classifyDeliveryWindow({ ...accepted, [field]: value }, DEADLINE_AT + 1),
      ).toEqual({ status: "review", reason });
    }
  });

  it("does not treat a missing storage field as an unsubmitted paid entitlement", () => {
    const incompleteRecord = {
      payment: "paid",
      deadlineAt: null,
      completeReadyAt: null,
    } as unknown as DeliveryWindowFacts;
    expect(classifyDeliveryWindow(incompleteRecord, SUBMITTED_AT)).toEqual({
      status: "review",
      reason: "invalid_submitted_at",
    });
  });

  it("routes unsupported payment states to review rather than making a money decision", () => {
    const disputed = { ...accepted, payment: "disputed" } as unknown as DeliveryWindowFacts;
    expect(classifyDeliveryWindow(disputed, DEADLINE_AT + 1)).toEqual({
      status: "review",
      reason: "invalid_payment_state",
    });
  });
});
