import { PDFDocument, PDFName } from "pdf-lib";
import type { ArtifactProvider, ArtifactRecord, ChildSlot, ProviderOutcome, PutArtifactCommand } from "./contracts";
import { canonicalJson, failed, sha256, validActionKey, validScope, ZERO_USAGE } from "./shared";
import { inspectMp3 } from "../rendering/audio";

const MAX_ARTIFACT_BYTES = 4 * 1024 * 1024;

export async function validateArtifactBytes(command: PutArtifactCommand, allowSynthetic: boolean): Promise<boolean> {
  if (!validScope(command.scope) || !validActionKey(command.idempotencyKey)
    || !command.bytes.length || command.bytes.length > MAX_ARTIFACT_BYTES) return false;
  if (!["letter", "certificate", "audio"].includes(command.kind)) return false;
  try {
    if (command.kind === "audio") {
      if (command.contentType !== "audio/mpeg"
        || !(command.provenance === "provider" || (allowSynthetic && command.provenance === "synthetic-fixture"))) return false;
      inspectMp3(command.bytes);
      return true;
    }
    if (command.contentType !== "application/pdf" || command.provenance !== "rendered") return false;
    if (new TextDecoder().decode(command.bytes.slice(0, 5)) !== "%PDF-") return false;
    const document = await PDFDocument.load(command.bytes, { updateMetadata: false, throwOnInvalidObject: true });
    if (document.getPageCount() !== 1 || document.isEncrypted) return false;
    if (document.getTitle() !== (command.kind === "letter" ? "A letter from Santa" : "North Pole certificate")) return false;
    for (const key of ["OpenAction", "AA", "AcroForm", "Names"]) {
      if (document.catalog.has(PDFName.of(key))) return false;
    }
    return document.getPages().every((page) => !page.node.has(PDFName.of("AA")) && (page.node.Annots()?.size() ?? 0) === 0);
  } catch { return false; }
}

export async function artifactRecord(command: PutArtifactCommand): Promise<ArtifactRecord> {
  const action = await sha256(command.idempotencyKey);
  const suffix = command.kind === "audio" ? "mp3" : "pdf";
  return {
    scope: { ...command.scope }, kind: command.kind,
    key: `orders/${command.scope.orderId}/revisions/${command.scope.revisionId}/children/${command.scope.slot}/${command.kind}/${action}.${suffix}`,
    contentType: command.contentType, size: command.bytes.length,
    sha256: await sha256(command.bytes), provenance: command.provenance,
  };
}

function validKey(key: string): boolean {
  return /^orders\/[A-Za-z0-9][A-Za-z0-9_-]{0,127}\/revisions\/[A-Za-z0-9][A-Za-z0-9_-]{0,127}\/children\/[1-4]\/(?:letter|certificate|audio)\/[a-f0-9]{64}\.(?:pdf|mp3)$/.test(key);
}

function storedRecord(object: R2Object): ArtifactRecord {
  const serialized = object.customMetadata?.artifact;
  if (!serialized || serialized.length > 4_000) throw new Error("artifact_metadata_invalid");
  const record = JSON.parse(serialized) as ArtifactRecord;
  if (!validScope(record.scope) || record.key !== object.key || record.size !== object.size
    || !validKey(record.key) || !/^[a-f0-9]{64}$/.test(record.sha256)
    || !["letter", "certificate", "audio"].includes(record.kind)
    || !["rendered", "provider", "synthetic-fixture"].includes(record.provenance)
    || !["application/pdf", "audio/mpeg"].includes(record.contentType)) throw new Error("artifact_metadata_invalid");
  const prefix = `orders/${record.scope.orderId}/revisions/${record.scope.revisionId}/children/${record.scope.slot}/${record.kind}/`;
  if (!record.key.startsWith(prefix) || record.contentType !== (record.kind === "audio" ? "audio/mpeg" : "application/pdf")) {
    throw new Error("artifact_metadata_invalid");
  }
  return record;
}

export class R2ArtifactProvider implements ArtifactProvider {
  constructor(private readonly bucket: R2Bucket | undefined, private readonly options: { allowSynthetic: boolean } = { allowSynthetic: false }) {}

  async put(command: PutArtifactCommand): Promise<ProviderOutcome<ArtifactRecord>> {
    if (!this.bucket) return failed("not_configured");
    if (!await validateArtifactBytes(command, this.options.allowSynthetic)) return failed("invalid_request");
    const record = await artifactRecord(command);
    try {
      const existing = await this.bucket.head(record.key);
      if (existing) {
        if (canonicalJson(storedRecord(existing)) !== canonicalJson(record)) return failed("idempotency_conflict");
        return { status: "accepted", reference: record.key, value: record, usage: { ...ZERO_USAGE }, replayed: true };
      }
      const object = await this.bucket.put(record.key, Uint8Array.from(command.bytes), {
        onlyIf: { etagDoesNotMatch: "*" },
        sha256: record.sha256,
        httpMetadata: { contentType: record.contentType, cacheControl: "private, no-store" },
        customMetadata: { artifact: JSON.stringify(record) },
      });
      if (!object) {
        const winner = await this.bucket.head(record.key);
        if (!winner || canonicalJson(storedRecord(winner)) !== canonicalJson(record)) return failed("idempotency_conflict");
      }
      return {
        status: "accepted", reference: record.key, value: record,
        usage: { units: object ? record.size : 0, unit: "byte", costUsdMicros: 0, certainty: object ? "unpriced" : "known" }, replayed: !object,
      };
    } catch {
      return { status: "unknown", code: "timeout", reference: record.key, reconcileRequired: true, usage: { ...ZERO_USAGE, certainty: "upper_bound" } };
    }
  }

  async get(key: string): Promise<{ record: ArtifactRecord; bytes: Uint8Array } | null> {
    if (!this.bucket) throw new Error("artifact_store_not_configured");
    if (!validKey(key)) return null;
    const object = await this.bucket.get(key);
    if (!object) return null;
    if (object.size > MAX_ARTIFACT_BYTES) throw new Error("artifact_size_invalid");
    const record = storedRecord(object);
    const bytes = new Uint8Array(await object.arrayBuffer());
    if (bytes.length !== record.size || await sha256(bytes) !== record.sha256) throw new Error("artifact_checksum_invalid");
    return { record, bytes };
  }

  async remove(key: string): Promise<void> {
    if (!this.bucket) throw new Error("artifact_store_not_configured");
    if (!validKey(key)) throw new Error("artifact_key_invalid");
    await this.bucket.delete(key);
  }
}

export async function validateCompleteManifest(
  expected: { orderId: string; revisionId: string; slots: readonly ChildSlot[] },
  records: readonly ArtifactRecord[],
  provider: ArtifactProvider,
  options: { allowSynthetic: boolean } = { allowSynthetic: false },
): Promise<{ valid: true; records: ArtifactRecord[] } | { valid: false; code: "incomplete" | "mismatched" | "access_unverified" | "invalid_content" }> {
  const slots = new Set(expected.slots);
  if (slots.size < 1 || slots.size > 4 || slots.size !== expected.slots.length || records.length !== slots.size * 3) {
    return { valid: false, code: "incomplete" };
  }
  const seen = new Set<string>();
  for (const record of records) {
    const identity = `${record.scope.slot}:${record.kind}`;
    if (record.scope.orderId !== expected.orderId || record.scope.revisionId !== expected.revisionId
      || !slots.has(record.scope.slot) || seen.has(identity)) return { valid: false, code: "mismatched" };
    seen.add(identity);
    let stored: Awaited<ReturnType<ArtifactProvider["get"]>>;
    try { stored = await provider.get(record.key); } catch { return { valid: false, code: "access_unverified" }; }
    if (!stored || canonicalJson(stored.record) !== canonicalJson(record)) return { valid: false, code: "access_unverified" };
    if (await sha256(stored.bytes) !== record.sha256 || stored.bytes.length !== record.size
      || !await validateArtifactBytes({ ...record, idempotencyKey: "manifest-validation", bytes: stored.bytes }, options.allowSynthetic)) {
      return { valid: false, code: "invalid_content" };
    }
  }
  return { valid: true, records: records.map((record) => structuredClone(record)) };
}
