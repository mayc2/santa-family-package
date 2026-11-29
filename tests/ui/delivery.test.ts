import { describe, expect, it } from "vitest";
import { deliveryHelpMessage } from "../../src/ui/shared/delivery";
import type { DeliveryCheckStatus } from "../../src/ui/shared/delivery";

describe("delivery help decisions", () => {
  it("does not turn any delivery-check label into payment confirmation", () => {
    const statuses: DeliveryCheckStatus[] = ["healthy", "unknown", "repair_pending", "refund_pending", "ineligible", "review_required"];
    for (const status of statuses) {
      const message = deliveryHelpMessage({ refund: null, delivery: { status } });
      expect(message).not.toContain("has confirmed your refund");
      expect(message.length).toBeGreaterThan(40);
    }
    expect(deliveryHelpMessage({ refund: null, delivery: { status: "healthy" } })).toContain("recent check may be reused");
    expect(deliveryHelpMessage({ refund: null, delivery: { status: "unknown" } })).toContain("does not confirm a missing file");
    expect(deliveryHelpMessage({ refund: null, delivery: { status: "ineligible" } })).toContain("normal access expiry does not establish a missed delivery");
  });

  it("uses the recorded refund state ahead of a delivery-check result", () => {
    expect(deliveryHelpMessage({ refund: { state: "succeeded" }, delivery: { status: "refund_pending" } })).toContain("payment provider has confirmed");
    for (const state of ["eligible", "requested", "pending", "failed"]) {
      expect(deliveryHelpMessage({ refund: { state }, delivery: { status: "healthy" } })).not.toContain("has confirmed your refund");
    }
    expect(deliveryHelpMessage({ refund: { state: "failed" } })).toContain("recorded refund obligation remains");
  });

  it("keeps unknown server state out of customer-facing text", () => {
    const message = deliveryHelpMessage({ refund: { state: "private-internal-state" } });
    expect(message).not.toContain("private-internal-state");
    expect(message).toContain("could not be confirmed");
    expect(deliveryHelpMessage({ refund: null })).toContain("No verified refund is recorded");
  });
});
