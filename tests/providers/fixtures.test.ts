import { describe, expect, it } from "vitest";
import { FixtureTextProvider, syntheticChildText } from "../../src/providers/fixtures/text";
import { FixtureSpeechProvider } from "../../src/providers/fixtures/speech";
import type { TextCommand } from "../../src/providers/contracts";
import { inspectMp3, validateAudioArtifact } from "../../src/rendering/audio";

const command: TextCommand = {
  scope: { orderId: "order_fixture", revisionId: "revision_1", slot: 1 },
  idempotencyKey: "text:order_fixture:revision_1:1",
  child: { slot: 1, displayName: "Zoë", interest: "drawing winter animals" },
};

describe("deterministic provider faults", () => {
  it("replays concurrent accepted work once and counts its cost once", async () => {
    const provider = new FixtureTextProvider();
    const results = await Promise.all([provider.generate(command), provider.generate(command)]);

    expect(results.map((result) => result.status)).toEqual(["accepted", "accepted"]);
    expect(provider.engine.inspect()).toMatchObject({ requests: 2, effects: 1, billedCostUsdMicros: 1_000 });
    expect(results.filter((result) => result.status === "accepted" && result.replayed)).toHaveLength(1);
    expect(results.reduce((total, result) => total + result.usage.costUsdMicros, 0)).toBe(1_000);
  });

  it("records timeout after acceptance as unknown and reconciles without repeating work", async () => {
    const provider = new FixtureTextProvider(["timeout_after_acceptance"]);
    const uncertain = await provider.generate(command);
    expect(uncertain).toMatchObject({ status: "unknown", reconcileRequired: true, usage: { certainty: "upper_bound" } });

    const recovered = await provider.reconcile(command.idempotencyKey);
    expect(recovered).toMatchObject({ status: "accepted", replayed: true, usage: { costUsdMicros: 0 } });
    expect(provider.engine.inspect()).toMatchObject({ effects: 1, billedCostUsdMicros: 1_000 });
  });

  it("keeps uncertainty explicit when no accepted result is found", async () => {
    const provider = new FixtureTextProvider(["timeout_before_acceptance"]);
    expect(await provider.generate(command)).toMatchObject({ status: "unknown", reconcileRequired: true });
    expect(await provider.reconcile(command.idempotencyKey)).toMatchObject({ status: "failed", code: "not_found" });
    expect(provider.engine.inspect().effects).toBe(0);
    expect(await provider.generate(command)).toMatchObject({ status: "accepted", replayed: false });
    expect(provider.engine.inspect().billedCostUsdMicros).toBe(1_000);
  });

  it("rejects a changed payload under the original idempotency key", async () => {
    const provider = new FixtureTextProvider();
    await provider.generate(command);
    expect(await provider.generate({ ...command, child: { ...command.child, displayName: "Amir" } }))
      .toMatchObject({ status: "failed", code: "idempotency_conflict", usage: { costUsdMicros: 0 } });
    expect(provider.engine.inspect().effects).toBe(1);
  });

  it("distinguishes rejection from a bounded retryable failure", async () => {
    const rejected = new FixtureTextProvider(["reject"]);
    expect(await rejected.generate(command)).toMatchObject({ status: "failed", retryable: false });
    const throttled = new FixtureTextProvider(["rate_limit"]);
    expect(await throttled.generate(command)).toMatchObject({ status: "failed", code: "rate_limited", retryable: true });
    expect(throttled.engine.inspect().billedCostUsdMicros).toBe(0);
    expect(await throttled.generate(command)).toMatchObject({ status: "accepted" });
  });

  it("does not accept a different child slot or mutable shared result", async () => {
    const provider = new FixtureTextProvider();
    expect(await provider.generate({ ...command, scope: { ...command.scope, slot: 2 } })).toMatchObject({ status: "failed" });
    const first = await provider.generate(command);
    if (first.status !== "accepted") throw new Error("fixture_failed");
    first.value.letter = "mutated by caller";
    const replay = await provider.generate(command);
    expect(replay.status === "accepted" && replay.value.letter).not.toBe("mutated by caller");
  });
});

describe("honest synthetic audio", () => {
  it("contains valid MP3 frames and is rejected by the production provenance policy", async () => {
    const provider = new FixtureSpeechProvider();
    const output = await provider.synthesize({ scope: command.scope, idempotencyKey: "speech:fixture", script: syntheticChildText(command.child).audioScript });
    if (output.status !== "accepted") throw new Error("fixture_failed");

    expect(output.value).toMatchObject({ contentType: "audio/mpeg", provenance: "synthetic-fixture" });
    expect(inspectMp3(output.value.bytes).durationSeconds).toBeCloseTo(60.084, 3);
    expect(() => validateAudioArtifact(output.value)).toThrow("audio_provenance");
    expect(validateAudioArtifact(output.value, true).bytes.length).toBe(120_168);
    expect(() => inspectMp3(output.value.bytes.slice(0, -20))).toThrow("truncated_audio");
    expect(() => validateAudioArtifact({ ...output.value, durationSeconds: 75 }, true)).toThrow("audio_duration_mismatch");
  });
});
