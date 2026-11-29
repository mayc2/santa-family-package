import { describe, expect, it, vi } from "vitest";
import { createGenerationProviders, syntheticChildText } from "../../src/providers";
import { syntheticMp3Bytes } from "../../src/providers/fixtures/audio-data";
import type { ProviderFetch } from "../../src/providers/http";
import type { TextCommand } from "../../src/providers/contracts";

const configuration = {
  APP_MODE: "staging", GENERATION_APPROVAL_VERSION: "contract-fixture-v1",
  AWS_REGION: "us-east-1", AWS_ACCESS_KEY_ID: "SYNTHETICACCESSKEY", AWS_SECRET_ACCESS_KEY: "synthetic-signing-key",
  BEDROCK_MODEL_ID: "approved.model-v1", BEDROCK_PROJECT_ID: "approved-project", POLLY_VOICE_ID: "Matthew", POLLY_ENGINE: "neural",
  TEXT_COST_UPPER_BOUND_MICROS: "6000", SPEECH_COST_UPPER_BOUND_MICROS: "8000",
};
const command: TextCommand = { scope: { orderId: "order_fixture", revisionId: "revision_fixture", slot: 1 }, idempotencyKey: "text:attempt_fixture",
  child: { slot: 1, displayName: "Zoë", interest: "paper stars" } };

describe("approved generation adapter contracts", () => {
  it("signs a bounded Converse request with one child and no tool configuration", async () => {
    let request: Request | undefined;
    const fetcher = vi.fn<ProviderFetch>(async (input, init) => {
      request = new Request(input, init);
      return Response.json({ stopReason: "end_turn", output: { message: { content: [{ text: JSON.stringify(syntheticChildText(command.child)) }] } }, usage: { totalTokens: 500 } },
        { headers: { "x-amzn-requestid": "synthetic_request_1" } });
    });
    const result = await createGenerationProviders(configuration, fetcher).text.generate(command);
    expect(result).toMatchObject({ status: "accepted", usage: { costUsdMicros: 6000, certainty: "upper_bound", units: 500, unit: "token" } });
    expect(fetcher).toHaveBeenCalledTimes(1);
    expect(request!.url).toBe("https://bedrock-runtime.us-east-1.amazonaws.com/model/approved.model-v1/converse");
    expect(request!.headers.get("authorization")).toMatch(/^AWS4-HMAC-SHA256 /);
    expect(request!.redirect).toBe("error");
    const body = await request!.json() as Record<string, unknown>;
    expect(body.projectIdentifier).toBe("approved-project");
    expect(body.inferenceConfig).toEqual({ maxTokens: 1200, temperature: 0.2 });
    expect(body).not.toHaveProperty("toolConfig");
    expect(JSON.stringify(body)).not.toContain(command.scope.orderId);
  });

  it("sends plain text to a fixed voice and verifies the returned MP3", async () => {
    let body: Record<string, unknown> | undefined;
    const fetcher = vi.fn<ProviderFetch>(async (input, init) => {
      const request = new Request(input, init);
      expect(request.url).toBe("https://polly.us-east-1.amazonaws.com/v1/speech");
      body = await request.json() as Record<string, unknown>;
      return new Response(Uint8Array.from(syntheticMp3Bytes()), { headers: { "content-type": "audio/mpeg", "x-amzn-requestid": "synthetic_request_2" } });
    });
    const script = syntheticChildText(command.child).audioScript;
    const result = await createGenerationProviders(configuration, fetcher).speech.synthesize({ scope: command.scope, idempotencyKey: "speech:attempt_fixture", script });
    expect(body).toMatchObject({ TextType: "text", Text: script, VoiceId: "Matthew", Engine: "neural", OutputFormat: "mp3" });
    expect(result).toMatchObject({ status: "accepted", value: { contentType: "audio/mpeg", provenance: "provider" }, usage: { costUsdMicros: 8000 } });
    expect(fetcher).toHaveBeenCalledTimes(1);
  });

  it("keeps network uncertainty billable and never repeats an unknown request", async () => {
    const fetcher = vi.fn<ProviderFetch>(async () => { throw new Error("synthetic-timeout"); });
    expect(await createGenerationProviders(configuration, fetcher).text.generate(command)).toMatchObject({ status: "unknown", reconcileRequired: true, usage: { costUsdMicros: 6000 } });
    expect(fetcher).toHaveBeenCalledTimes(1);
  });

  it("blocks missing prices, approvals, default projects, and synthetic mode on a public origin", () => {
    for (const patch of [{ TEXT_COST_UPPER_BOUND_MICROS: "0" }, { GENERATION_APPROVAL_VERSION: "" }, { BEDROCK_PROJECT_ID: "default" }]) {
      expect(() => createGenerationProviders({ ...configuration, ...patch })).toThrow("generation_provider_configuration_required");
    }
    expect(() => createGenerationProviders({ APP_MODE: "synthetic", ADULT_ORIGIN: "https://public.example.com", VIEWER_ORIGIN: "https://viewer.example.invalid" })).toThrow();
  });
});
