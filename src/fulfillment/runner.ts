import type { WorkflowStep } from "cloudflare:workers";
import { NonRetryableError } from "cloudflare:workflows";
import type { OrderRecord, ProviderAttemptRecord, RevisionRecord } from "../domain/order-types";
import type { ArtifactProvider, ArtifactRecord, ChildPersonalization, GeneratedChildText, ProviderOutcome, SpeechProvider, TextProvider } from "../providers/contracts";
import { validateCompleteManifest } from "../providers/artifacts";
import { renderChildPdfs } from "../rendering/pdf";
import { ContentValidationError, validateGeneratedText } from "../rendering/schema";
import { OrderLedger } from "../storage/index";
import type { NativeTracing } from "../observability/index";
import { observeOperation, OperationError, durableErrorCode, type StageName } from "../observability/operations";
import { sha256 } from "../worker-api/http";
import { familyPersonalization, printableFamily } from "./personalization";

export interface FulfillmentParams { orderId: string; revisionId: string; deletionGeneration: number }
export interface GenerationProviders {
  text: TextProvider;
  speech: SpeechProvider;
  textProviderName: string;
  speechProviderName: string;
  textCostUpperBoundMicros: number;
  speechCostUpperBoundMicros: number;
}
export interface FulfillmentDependencies extends GenerationProviders {
  ledger: OrderLedger;
  bucket: R2Bucket;
  artifacts: ArtifactProvider;
  tracing: NativeTracing;
  allowSynthetic: boolean;
  isFrozen?: () => Promise<boolean>;
  now?: () => number;
}
type StageResult = { outputRef: string };
interface Receipt {
  version: 1;
  attemptId: string;
  orderId: string;
  revisionId: string;
  deletionGeneration: number;
  stage: "text" | "audio" | "pdf";
  slot: number;
  providerRef: string;
  actualCostMicros: number | null;
  value: GeneratedChildText | ArtifactRecord | ArtifactRecord[];
}
// Capacity contention can wait without buying another provider attempt. Every
// eventual claim still checks the immutable deadline and permanent cost cap.
const RETRY_CONFIG = { retries: { limit: 6, delay: "5 seconds", backoff: "exponential" }, timeout: "2 minutes" } as const;

function opaque(value: unknown): value is string { return typeof value === "string" && /^[A-Za-z0-9][A-Za-z0-9_-]{0,127}$/.test(value); }
export function validFulfillmentParams(value: unknown): value is FulfillmentParams {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const p = value as Record<string, unknown>;
  return Object.keys(p).length === 3 && opaque(p.orderId) && opaque(p.revisionId)
    && Number.isSafeInteger(p.deletionGeneration) && Number(p.deletionGeneration) >= 0;
}
export function receiptKey(attempt: Pick<ProviderAttemptRecord, "orderId" | "revisionId" | "id">): string {
  return `orders/${attempt.orderId}/revisions/${attempt.revisionId}/working/${attempt.id}.json`;
}

/** Only private R2 contains generated content; durable step outputs contain references. */
export class FulfillmentRunner {
  private readonly now: () => number;
  constructor(private readonly dependencies: FulfillmentDependencies) { this.now = dependencies.now ?? Date.now; }

  private async context(params: FulfillmentParams): Promise<{ order: OrderRecord; revision: RevisionRecord; children: ChildPersonalization[] }> {
    if (await this.dependencies.isFrozen?.()) throw new OperationError("state_conflict");
    const { ledger } = this.dependencies;
    const revision = await ledger.getRevision(params.revisionId);
    const order = await ledger.getOrder(params.orderId);
    if (!revision || !order || revision.orderId !== order.id || order.paymentState !== "paid"
      || order.contentState !== "active" || order.deletionGeneration !== params.deletionGeneration
      || revision.deletionGeneration !== params.deletionGeneration || !revision.payload
      || !["queued", "running", "ready"].includes(revision.status)) throw new OperationError("state_conflict");
    let children: ChildPersonalization[];
    try { children = familyPersonalization(revision.payload).children; }
    catch { throw new OperationError("content_invalid"); }
    if (children.length !== revision.childCount) throw new OperationError("content_invalid");
    return { order, revision, children };
  }

  private async receipt(key: string, params: FulfillmentParams, stage: Receipt["stage"], slot: number): Promise<Receipt> {
    if (!key.startsWith(`orders/${params.orderId}/revisions/${params.revisionId}/working/`)) throw new OperationError("state_conflict");
    const object = await this.dependencies.bucket.get(key);
    if (!object || object.size > 24_000) throw new OperationError("provider_unknown");
    const body = await object.text();
    if (await sha256(body) !== object.customMetadata?.sha256) throw new OperationError("content_invalid");
    const value = JSON.parse(body) as Receipt;
    if (value.version !== 1 || value.orderId !== params.orderId || value.revisionId !== params.revisionId
      || value.deletionGeneration !== params.deletionGeneration || value.stage !== stage || value.slot !== slot) {
      throw new OperationError("state_conflict");
    }
    return value;
  }

  private async saveReceipt(attempt: ProviderAttemptRecord, receipt: Receipt): Promise<string> {
    const body = JSON.stringify(receipt);
    const digest = await sha256(body);
    const key = receiptKey(attempt);
    const result = await this.dependencies.bucket.put(key, body, {
      onlyIf: { etagDoesNotMatch: "*" }, sha256: digest,
      httpMetadata: { contentType: "application/json", cacheControl: "private, no-store" },
      customMetadata: { sha256: digest, attemptId: attempt.id, generation: String(attempt.deletionGeneration) },
    });
    if (!result) {
      const previous = await this.dependencies.bucket.head(key);
      if (previous?.customMetadata?.sha256 !== digest) throw new OperationError("state_conflict");
    }
    return key;
  }

  private async claim(params: FulfillmentParams, stage: "text" | "audio" | "pdf", child: ChildPersonalization): Promise<ProviderAttemptRecord> {
    if (await this.dependencies.isFrozen?.()) throw new OperationError("state_conflict");
    const d = this.dependencies;
    const result = await d.ledger.claimProviderAttempt({
      actionKey: `${stage}:${params.revisionId}:${child.slot}`,
      revisionId: params.revisionId,
      provider: stage === "text" ? d.textProviderName : stage === "audio" ? d.speechProviderName : "local-pdf",
      estimatedCostMicros: stage === "text" ? d.textCostUpperBoundMicros : stage === "audio" ? d.speechCostUpperBoundMicros : 0,
      leaseToken: crypto.randomUUID(), leaseMs: 120_000, now: this.now(),
    });
    if (result.status === "rejected") {
      const code = result.reason === "provider_outcome_unknown" ? "provider_unknown"
        : result.reason === "provider_capacity_busy" ? "provider_busy"
        : result.reason === "provider_budget_exhausted" ? "budget_exhausted"
        : result.reason === "provider_attempts_exhausted" ? "provider_rejected"
        : result.reason === "provider_not_configured" ? "operation_failed" : "state_conflict";
      throw new OperationError(code);
    }
    return result.value;
  }

  private async accepted<T>(attempt: ProviderAttemptRecord, outcome: ProviderOutcome<T>): Promise<Extract<ProviderOutcome<T>, { status: "accepted" }>> {
    if (outcome.status === "accepted") return outcome;
    await this.dependencies.ledger.finishProviderAttempt({
      attemptId: attempt.id, leaseToken: attempt.leaseToken,
      status: outcome.status === "unknown" ? "unknown" : "failed",
      ...(outcome.status === "unknown" && outcome.reference ? { providerRef: outcome.reference } : {}),
      ...(outcome.status === "failed" && outcome.usage.certainty === "known" ? { actualCostMicros: outcome.usage.costUsdMicros } : {}),
      now: this.now(),
    });
    throw new OperationError(outcome.status === "unknown" ? "provider_unknown" : outcome.retryable ? "provider_failed" : "provider_rejected");
  }

  private async finish(attempt: ProviderAttemptRecord, receipt: Receipt): Promise<StageResult> {
    // Persist before success so a crash can be reconciled without another paid request.
    const outputRef = await this.saveReceipt(attempt, receipt);
    const finish = await this.dependencies.ledger.finishProviderAttempt({
      attemptId: attempt.id, leaseToken: attempt.leaseToken, status: "succeeded",
      providerRef: receipt.providerRef, outputRef,
      ...(receipt.actualCostMicros === null ? {} : { actualCostMicros: receipt.actualCostMicros }), now: this.now(),
    });
    if (finish.status === "rejected") throw new OperationError("provider_unknown");
    // A deletion that started during a provider call cannot publish the result.
    await this.context({ orderId: attempt.orderId, revisionId: attempt.revisionId, deletionGeneration: attempt.deletionGeneration });
    return { outputRef };
  }

  private async text(params: FulfillmentParams, slot: number): Promise<StageResult> {
    const { children } = await this.context(params);
    const child = children[slot - 1];
    if (!child) throw new OperationError("content_invalid");
    const attempt = await this.claim(params, "text", child);
    if (attempt.status === "succeeded" && attempt.outputRef) return { outputRef: attempt.outputRef };
    let outcome: ProviderOutcome<GeneratedChildText>;
    try { outcome = await this.dependencies.text.generate({ scope: { orderId: params.orderId, revisionId: params.revisionId, slot: child.slot }, child, idempotencyKey: attempt.id }); }
    catch {
      await this.dependencies.ledger.finishProviderAttempt({ attemptId: attempt.id, leaseToken: attempt.leaseToken, status: "unknown", now: this.now() });
      throw new OperationError("provider_unknown");
    }
    const accepted = await this.accepted(attempt, outcome);
    let value: GeneratedChildText;
    try { value = validateGeneratedText(child, accepted.value); }
    catch {
      await this.dependencies.ledger.finishProviderAttempt({ attemptId: attempt.id, leaseToken: attempt.leaseToken, status: "failed", providerRef: accepted.reference,
        ...(accepted.usage.certainty === "known" ? { actualCostMicros: accepted.usage.costUsdMicros } : {}), now: this.now() });
      throw new OperationError("content_invalid");
    }
    return this.finish(attempt, { version: 1, attemptId: attempt.id, ...params, stage: "text", slot,
      providerRef: accepted.reference, actualCostMicros: accepted.usage.certainty === "known" ? accepted.usage.costUsdMicros : null, value });
  }

  private async record(record: ArtifactRecord, params: FulfillmentParams): Promise<void> {
    const result = await this.dependencies.ledger.recordArtifact({
      revisionId: params.revisionId, childSlot: record.scope.slot - 1,
      kind: record.kind === "letter" ? "letter_pdf" : record.kind === "certificate" ? "certificate_pdf" : "audio_mp3",
      objectKey: record.key, sha256: record.sha256, byteLength: record.size,
      mimeType: record.kind === "audio" ? "audio/mpeg" : "application/pdf",
      verifiedAt: this.now(), deletionGeneration: params.deletionGeneration, now: this.now(),
    });
    if (result.status === "rejected") throw new OperationError("state_conflict");
  }

  private async pdf(params: FulfillmentParams, slot: number, textResult: StageResult): Promise<{ assetCount: number }> {
    const { children } = await this.context(params);
    const child = children[slot - 1];
    if (!child) throw new OperationError("content_invalid");
    // Rendering is free but still holds a durable lease through every object write.
    // Deletion cannot finish while a renderer could recreate child content.
    const attempt = await this.claim(params, "pdf", child);
    if (attempt.status === "succeeded" && attempt.outputRef) {
      const previous = await this.receipt(attempt.outputRef, params, "pdf", slot);
      if (!Array.isArray(previous.value) || previous.value.length !== 2) throw new OperationError("content_invalid");
      for (const record of previous.value) await this.record(record, params);
      return { assetCount: 2 };
    }
    try {
      const receipt = await this.receipt(textResult.outputRef, params, "text", slot);
      const value = validateGeneratedText(child, receipt.value);
      const pdfs = await renderChildPdfs(child, value);
      const records: ArtifactRecord[] = [];
      for (const [kind, bytes] of [["letter", pdfs.letter], ["certificate", pdfs.certificate]] as const) {
        const result = await this.dependencies.artifacts.put({
          scope: { orderId: params.orderId, revisionId: params.revisionId, slot: child.slot }, kind,
          idempotencyKey: `${kind}:${params.revisionId}:${slot}:${pdfs.templateVersion}`, bytes,
          contentType: "application/pdf", provenance: "rendered",
        });
        if (result.status !== "accepted") throw new OperationError(result.status === "unknown" ? "provider_unknown" : "content_invalid");
        records.push(result.value);
      }
      await this.finish(attempt, { version: 1, attemptId: attempt.id, ...params, stage: "pdf", slot,
        providerRef: `renderer-${attempt.id}`, actualCostMicros: 0, value: records });
      for (const record of records) await this.record(record, params);
    } catch (error) {
      const invalid = error instanceof ContentValidationError || (error instanceof OperationError && error.code === "content_invalid");
      await this.dependencies.ledger.finishProviderAttempt({ attemptId: attempt.id, leaseToken: attempt.leaseToken,
        status: invalid ? "failed" : "unknown", ...(invalid ? { actualCostMicros: 0 } : {}), now: this.now() });
      throw new OperationError(invalid ? "content_invalid" : "provider_unknown");
    }
    return { assetCount: 2 };
  }

  private async audio(params: FulfillmentParams, slot: number, textResult: StageResult): Promise<StageResult> {
    const { children } = await this.context(params);
    const child = children[slot - 1];
    if (!child) throw new OperationError("content_invalid");
    const attempt = await this.claim(params, "audio", child);
    if (attempt.status === "succeeded" && attempt.outputRef) {
      const previous = await this.receipt(attempt.outputRef, params, "audio", slot);
      await this.record(previous.value as ArtifactRecord, params);
      return { outputRef: attempt.outputRef };
    }
    const generated = await this.receipt(textResult.outputRef, params, "text", slot);
    const value = validateGeneratedText(child, generated.value);
    let outcome: Awaited<ReturnType<SpeechProvider["synthesize"]>>;
    try { outcome = await this.dependencies.speech.synthesize({ scope: { orderId: params.orderId, revisionId: params.revisionId, slot: child.slot }, script: value.audioScript, idempotencyKey: attempt.id }); }
    catch {
      await this.dependencies.ledger.finishProviderAttempt({ attemptId: attempt.id, leaseToken: attempt.leaseToken, status: "unknown", now: this.now() });
      throw new OperationError("provider_unknown");
    }
    const accepted = await this.accepted(attempt, outcome);
    const artifact = await this.dependencies.artifacts.put({ scope: { orderId: params.orderId, revisionId: params.revisionId, slot: child.slot },
      kind: "audio", idempotencyKey: attempt.id, bytes: accepted.value.bytes, contentType: accepted.value.contentType, provenance: accepted.value.provenance });
    if (artifact.status !== "accepted") {
      // Accepted speech with an uncertain storage write must be reconciled, never regenerated blindly.
      await this.dependencies.ledger.finishProviderAttempt({ attemptId: attempt.id, leaseToken: attempt.leaseToken, status: "unknown", providerRef: accepted.reference, now: this.now() });
      throw new OperationError("provider_unknown");
    }
    const result = await this.finish(attempt, { version: 1, attemptId: attempt.id, ...params, stage: "audio", slot,
      providerRef: accepted.reference, actualCostMicros: accepted.usage.certainty === "known" ? accepted.usage.costUsdMicros : null, value: artifact.value });
    await this.record(artifact.value, params);
    return result;
  }

  private async publish(params: FulfillmentParams): Promise<{ status: "ready"; assets: number }> {
    const { children } = await this.context(params);
    const records = await this.dependencies.ledger.listArtifacts(params.revisionId);
    const providerRecords: ArtifactRecord[] = [];
    for (const record of records) {
      const stored = await this.dependencies.artifacts.get(record.objectKey);
      if (!stored || stored.record.sha256 !== record.sha256 || stored.record.size !== record.byteLength
        || stored.record.scope.slot !== record.childSlot + 1) throw new OperationError("content_invalid");
      providerRecords.push(stored.record);
    }
    const manifest = await validateCompleteManifest({ orderId: params.orderId, revisionId: params.revisionId, slots: children.map(child => child.slot) }, providerRecords, this.dependencies.artifacts, { allowSynthetic: this.dependencies.allowSynthetic });
    if (!manifest.valid) throw new OperationError("content_invalid");
    const manifestHash = await sha256(JSON.stringify(manifest.records));
    const published = await this.dependencies.ledger.publishRevision({ revisionId: params.revisionId, manifestHash, accessVerifiedAt: this.now(), now: this.now() });
    if (published.status === "rejected") throw new OperationError("state_conflict");
    return { status: "ready", assets: manifest.records.length };
  }

  async run(params: FulfillmentParams, instanceId: string, step: WorkflowStep): Promise<{ status: "ready"; assets: number }> {
    if (!validFulfillmentParams(params) || !opaque(instanceId)) throw new OperationError("state_conflict");
    const correlationId = await sha256(`${params.orderId}:${params.revisionId}`);
    const observed = async <T>(stage: StageName, operation: () => Promise<T>): Promise<T> => {
      try { return await observeOperation({ operation: "workflow.stage", stage, correlationId, tracing: this.dependencies.tracing }, operation); }
      catch (error) {
        const code = durableErrorCode(error);
        if (["content_invalid", "provider_rejected", "budget_exhausted"].includes(code)) {
          // Record an objective terminal failure before asking the runtime to stop.
          // A permanent rejection must not purchase a new attempt on every retry.
          try { await this.dependencies.ledger.failRevision({ revisionId: params.revisionId,
            reason: code === "content_invalid" ? "invalid_output" : "provider_failure",
            evidenceRef: await sha256(`${instanceId}:${code}`), now: this.now() }); }
          catch { /* The entrypoint repeats this durable record; deadlines remain independent. */ }
          throw new NonRetryableError(code);
        }
        if (["provider_unknown", "state_conflict", "access_denied"].includes(code)) throw new NonRetryableError(code);
        throw new OperationError(code);
      }
    };
    const initial = await step.do("verify-entitlement", RETRY_CONFIG, () => observed("entitlement", async () => {
      const context = await this.context(params);
      if (context.revision.workflowId !== instanceId) throw new OperationError("state_conflict");
      try { await printableFamily(context.revision.payload!); }
      catch { throw new OperationError("content_invalid"); }
      return { childCount: context.children.length };
    }));
    for (let slot = 1; slot <= initial.childCount; slot++) {
      const text = await step.do(`text-${slot}`, RETRY_CONFIG, () => observed("text", () => this.text(params, slot)));
      await step.do(`pdf-${slot}`, RETRY_CONFIG, () => observed("pdf", () => this.pdf(params, slot, text)));
      await step.do(`audio-${slot}`, RETRY_CONFIG, () => observed("audio", () => this.audio(params, slot, text)));
    }
    return step.do("validate-and-publish", RETRY_CONFIG, () => observed("publish", () => this.publish(params)));
  }
}
