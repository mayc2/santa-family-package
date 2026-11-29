import { WorkflowEntrypoint, tracing, type WorkflowEvent, type WorkflowStep } from "cloudflare:workers";
import { NonRetryableError } from "cloudflare:workflows";
import { OrderLedger } from "../storage/index";
import { loadRuntimeConfiguration } from "../runtime-config";
import { R2ArtifactProvider } from "../providers/artifacts";
import { createGenerationProviders } from "../providers/index";
import { OperationError, durableErrorCode } from "../observability/operations";
import { sha256 } from "../worker-api/http";
import { FulfillmentRunner, type FulfillmentParams } from "./runner";
import { isTrafficFrozen } from "../runtime-control";

export class FamilyFulfillment extends WorkflowEntrypoint<AdultApiEnv, FulfillmentParams> {
  override async run(event: WorkflowEvent<FulfillmentParams>, step: WorkflowStep): Promise<unknown> {
    const ledger = new OrderLedger(this.env.ORDER_DB);
    try {
      const config = loadRuntimeConfiguration(this.env);
      if (config.mode !== "synthetic" && (!config.providersApproved || !config.childDataApproved)) throw new OperationError("operation_failed");
      const providers = createGenerationProviders(this.env);
      if (config.mode === "synthetic") {
        await ledger.configureProviderLimit(providers.textProviderName, 4);
        await ledger.configureProviderLimit(providers.speechProviderName, 4);
        await ledger.configureProviderLimit("local-pdf", 4);
      }
      // Deployed concurrency limits are private, measured D1 configuration.
      return await new FulfillmentRunner({
        ...providers, ledger, bucket: this.env.PACKAGE_ASSETS,
        artifacts: new R2ArtifactProvider(this.env.PACKAGE_ASSETS, { allowSynthetic: config.mode === "synthetic" }),
        tracing, allowSynthetic: config.mode === "synthetic",
        isFrozen: () => isTrafficFrozen(this.env, this.env.PACKAGE_ASSETS),
      }).run(event.payload, event.instanceId, step);
    } catch (error) {
      const code = durableErrorCode(error);
      if (["content_invalid", "provider_failed", "provider_rejected", "budget_exhausted"].includes(code)) {
        await step.do("record-terminal-failure", { retries: { limit: 2, delay: "1 second" }, timeout: "30 seconds" }, async () => {
          try {
            const result = await ledger.failRevision({ revisionId: event.payload.revisionId,
              reason: code === "content_invalid" ? "invalid_output" : "provider_failure",
              evidenceRef: await sha256(`${event.instanceId}:${code}`), now: Date.now() });
            return { recorded: result.status !== "rejected" };
          } catch { throw new NonRetryableError("failure_record_unavailable"); }
        });
      }
      // Raw provider errors and user content must never enter persisted workflow errors.
      throw new NonRetryableError(code);
    }
  }
}
