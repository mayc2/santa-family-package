export type DeliveryCheckStatus = "healthy" | "unknown" | "repair_pending" | "refund_pending" | "ineligible" | "review_required";

export interface DeliveryHelpResult {
  refund: { state: string } | null;
  delivery?: { status: DeliveryCheckStatus };
}

/** Payment confirmation comes from the recorded refund, never a delivery-check label. */
export function deliveryHelpMessage(result: DeliveryHelpResult): string {
  if (result.refund) {
    switch (result.refund.state) {
      case "succeeded": return "The payment provider has confirmed your refund. The time it takes to appear on your statement depends on your payment provider.";
      case "eligible": return "Your order has a verified refund obligation. The refund has not yet been confirmed by the payment provider. Check this account for updates.";
      case "requested":
      case "pending": return "Your refund is being processed. The payment provider has not yet confirmed completion. Check this account for updates.";
      case "failed": return "Your refund is not complete. The recorded refund obligation remains under review after a payment-provider failure. Check this account for updates.";
      default: return "A refund record exists, but its completion could not be confirmed. Check this account for updates.";
    }
  }
  switch (result.delivery?.status) {
    case "healthy": return "The latest verified delivery check found the complete package available. A recent check may be reused; this message does not mean a new check was performed just now. If you still cannot open a file, try again shortly.";
    case "unknown": return "We could not confirm the delivery check. It may still be running or temporarily unavailable. This does not confirm a missing file or a refund. Try again shortly.";
    case "repair_pending": return "A package update or repair is pending. Refresh the package status to follow its progress. A refund has not been confirmed by this check.";
    case "refund_pending": return "The delivery check indicates a refund is pending, but payment-provider completion is not confirmed here. Refresh the account status for the recorded refund decision and progress.";
    case "ineligible": return "This check did not confirm eligibility for an automatic repair or refund. Review the package’s production, payment, and access status. An unfinished checklist or normal access expiry does not establish a missed delivery.";
    case "review_required": return "The delivery check needs further review. A refund has not been confirmed. Check this account for updates.";
    default: return "No verified refund is recorded at the moment. Refresh the package status to see its current delivery deadline and access status.";
  }
}
