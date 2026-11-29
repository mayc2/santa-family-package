import type { ArtifactProvider, ArtifactRecord, ProviderOutcome, PutArtifactCommand } from "../contracts";
import { artifactRecord, validateArtifactBytes } from "../artifacts";
import { failed } from "../shared";
import { FixtureEngine } from "./engine";
import type { FixtureFault } from "./engine";

export class FixtureArtifactProvider implements ArtifactProvider {
  readonly engine: FixtureEngine<ArtifactRecord>;
  private readonly objects = new Map<string, { record: ArtifactRecord; bytes: Uint8Array }>();

  constructor(faults: readonly FixtureFault[] = []) { this.engine = new FixtureEngine("fixture_artifact", faults); }

  async put(command: PutArtifactCommand): Promise<ProviderOutcome<ArtifactRecord>> {
    if (!await validateArtifactBytes(command, true)) return failed("invalid_request");
    const record = await artifactRecord(command);
    return this.engine.execute(command.idempotencyKey, record, () => {
      this.objects.set(record.key, { record, bytes: Uint8Array.from(command.bytes) });
      return record;
    }, { units: command.bytes.length, unit: "byte", costUsdMicros: 0, certainty: "known" });
  }

  async get(key: string): Promise<{ record: ArtifactRecord; bytes: Uint8Array } | null> {
    const result = this.objects.get(key);
    return result ? structuredClone(result) : null;
  }

  async remove(key: string): Promise<void> { this.objects.delete(key); }
}
