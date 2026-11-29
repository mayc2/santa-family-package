import type { ProviderAttemptRecord } from "../domain/order-types";
import { sha256 } from "../worker-api/http";
import { receiptKey } from "./runner";

export type StoredAttemptEvidence = { status: "unknown" } | {
  status: "succeeded"; providerRef: string; outputRef: string; actualCostMicros?: number;
};

/**
 * Recover an accepted result after the R2 write succeeded but the D1 commit did not.
 * Absence is never proof of provider failure. Retain its reserved cost and lease.
 */
export async function reconcileStoredAttempt(attempt: ProviderAttemptRecord, bucket: R2Bucket): Promise<StoredAttemptEvidence> {
  try {
    const outputRef = receiptKey(attempt);
    const object = await bucket.get(outputRef);
    if (!object || object.size > 24_000 || object.customMetadata?.attemptId !== attempt.id
      || object.customMetadata.generation !== String(attempt.deletionGeneration)) return { status: "unknown" };
    const body = await object.text();
    if (await sha256(body) !== object.customMetadata.sha256) return { status: "unknown" };
    const receipt = JSON.parse(body) as Record<string, unknown>;
    if (receipt.version !== 1 || receipt.attemptId !== attempt.id || receipt.orderId !== attempt.orderId
      || receipt.revisionId !== attempt.revisionId || receipt.deletionGeneration !== attempt.deletionGeneration
      || !["text", "audio", "pdf"].includes(String(receipt.stage))
      || !Number.isInteger(receipt.slot) || Number(receipt.slot) < 1 || Number(receipt.slot) > 4
      || attempt.actionKey !== `${String(receipt.stage)}:${attempt.revisionId}:${String(receipt.slot)}`
      || typeof receipt.providerRef !== "string" || !receipt.providerRef || receipt.providerRef.length > 512
      || (attempt.providerRef !== null && receipt.providerRef !== attempt.providerRef)
      || (receipt.actualCostMicros !== null && (!Number.isSafeInteger(receipt.actualCostMicros) || Number(receipt.actualCostMicros) < 0))
      || !receipt.value || typeof receipt.value !== "object") return { status: "unknown" };
    return { status: "succeeded", providerRef: receipt.providerRef, outputRef,
      ...(receipt.actualCostMicros === null ? {} : { actualCostMicros: Number(receipt.actualCostMicros) }) };
  } catch { return { status: "unknown" }; }
}
