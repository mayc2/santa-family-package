import type { AudioArtifact, ProviderOutcome, SpeechCommand, SpeechProvider } from "../contracts";
import { failed, validScope } from "../shared";
import { FixtureEngine } from "./engine";
import type { FixtureFault } from "./engine";
import { syntheticMp3Bytes } from "./audio-data";
import { validateAudioScript } from "../../rendering/schema";
import { inspectMp3 } from "../../rendering/audio";

export class FixtureSpeechProvider implements SpeechProvider {
  readonly engine: FixtureEngine<AudioArtifact>;

  constructor(faults: readonly FixtureFault[] = []) { this.engine = new FixtureEngine("fixture_speech", faults); }

  async synthesize(command: SpeechCommand): Promise<ProviderOutcome<AudioArtifact>> {
    if (!validScope(command.scope)) return failed("invalid_request");
    try { validateAudioScript(command.script); } catch { return failed("invalid_request"); }
    return this.engine.execute(command.idempotencyKey, command, () => {
      const bytes = syntheticMp3Bytes();
      return { bytes, contentType: "audio/mpeg", durationSeconds: inspectMp3(bytes).durationSeconds, provenance: "synthetic-fixture" };
    }, { units: command.script.length, unit: "character", costUsdMicros: 2_000, certainty: "known" });
  }

  reconcile(idempotencyKey: string): Promise<ProviderOutcome<AudioArtifact>> {
    return this.engine.reconcile(idempotencyKey);
  }
}
