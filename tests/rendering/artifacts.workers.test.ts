import { env } from "cloudflare:workers";
import { beforeAll, beforeEach, describe, expect, it } from "vitest";
import { R2ArtifactProvider, validateCompleteManifest } from "../../src/providers/artifacts";
import { renderChildPdfs } from "../../src/rendering/pdf";
import { syntheticChildText } from "../../src/providers/fixtures/text";
import { syntheticMp3Bytes } from "../../src/providers/fixtures/audio-data";
import type { ArtifactRecord, PutArtifactCommand } from "../../src/providers/contracts";

declare module "cloudflare:workers" { interface ProvidedEnv { PACKAGE_ASSETS: R2Bucket } }

const child = { slot: 1 as const, displayName: "Zoë", interest: "drawing" };
const scope = { orderId: "provider_fixture", revisionId: "revision_1", slot: 1 as const };
let pdfs: Awaited<ReturnType<typeof renderChildPdfs>>;
const provider = new R2ArtifactProvider(env.PACKAGE_ASSETS, { allowSynthetic: true });

beforeAll(async () => { pdfs = await renderChildPdfs(child, syntheticChildText(child)); });
beforeEach(async () => {
  const objects = await env.PACKAGE_ASSETS.list({ prefix: "orders/provider_fixture/" });
  if (objects.objects.length) await env.PACKAGE_ASSETS.delete(objects.objects.map((object) => object.key));
});

function command(kind: "letter" | "certificate" | "audio"): PutArtifactCommand {
  return {
    scope, kind, idempotencyKey: `fixture:${kind}`,
    bytes: kind === "audio" ? syntheticMp3Bytes() : pdfs[kind],
    contentType: kind === "audio" ? "audio/mpeg" : "application/pdf",
    provenance: kind === "audio" ? "synthetic-fixture" : "rendered",
  };
}

describe("real R2 artifact boundaries", () => {
  it("uses conditional immutable writes under concurrent replay", async () => {
    const outcomes = await Promise.all([provider.put(command("letter")), provider.put(command("letter"))]);
    expect(outcomes).toMatchObject([{ status: "accepted" }, { status: "accepted" }]);
    expect(outcomes.filter((outcome) => outcome.status === "accepted" && outcome.replayed)).toHaveLength(1);
    expect((await env.PACKAGE_ASSETS.list({ prefix: "orders/provider_fixture/" })).objects).toHaveLength(1);
  });

  it("requires all three verified child assets and explicit synthetic permission", async () => {
    const records: ArtifactRecord[] = [];
    for (const kind of ["letter", "certificate", "audio"] as const) {
      const outcome = await provider.put(command(kind));
      if (outcome.status !== "accepted") throw new Error(`fixture_storage_failed:${outcome.status}:${outcome.code}`);
      records.push(outcome.value);
    }
    const expected = { orderId: scope.orderId, revisionId: scope.revisionId, slots: [1 as const] };
    expect(await validateCompleteManifest(expected, records.slice(0, 2), provider, { allowSynthetic: true })).toEqual({ valid: false, code: "incomplete" });
    expect(await validateCompleteManifest(expected, records, provider)).toEqual({ valid: false, code: "invalid_content" });
    expect(await validateCompleteManifest(expected, records, provider, { allowSynthetic: true })).toMatchObject({ valid: true });
    expect(await validateCompleteManifest({ ...expected, revisionId: "other_revision" }, records, provider, { allowSynthetic: true })).toEqual({ valid: false, code: "mismatched" });
    await provider.remove(records[2]!.key);
    expect(await validateCompleteManifest(expected, records, provider, { allowSynthetic: true })).toEqual({ valid: false, code: "access_unverified" });
  });

  it("rejects mislabeled files, missing configuration, and synthetic production audio", async () => {
    expect(await provider.put({ ...command("letter"), bytes: pdfs.certificate })).toMatchObject({ status: "failed", code: "invalid_request" });
    expect(await new R2ArtifactProvider(undefined).put(command("letter"))).toMatchObject({ status: "failed", code: "not_configured" });
    expect(await new R2ArtifactProvider(env.PACKAGE_ASSETS).put(command("audio"))).toMatchObject({ status: "failed", code: "invalid_request" });
  });
});
