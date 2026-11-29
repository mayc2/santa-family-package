import { BedrockTextProvider, PollySpeechProvider } from "./aws-generation";
import type { AwsGenerationConfiguration } from "./aws-generation";
import type { SpeechProvider, TextProvider } from "./contracts";
import type { ProviderFetch } from "./http";
import { FixtureSpeechProvider } from "./fixtures/speech";
import { FixtureTextProvider } from "./fixtures/text";

export * from "./contracts";
export { R2ArtifactProvider, validateCompleteManifest } from "./artifacts";
export { FixtureTextProvider, syntheticChildText } from "./fixtures/text";
export { FixtureSpeechProvider } from "./fixtures/speech";
export { createEmailProvider, ResendEmailProvider } from "./resend";
export type { RecipientResolver, EmailConfiguration } from "./resend";
export { verifyResendWebhook } from "./resend-webhook";
export type { VerifiedNotificationEvent } from "./resend-webhook";

export interface GenerationProviders {
  text: TextProvider;
  speech: SpeechProvider;
  textProviderName: string;
  speechProviderName: string;
  textCostUpperBoundMicros: number;
  speechCostUpperBoundMicros: number;
}

export class ProviderConfigurationError extends Error {
  constructor() { super("generation_provider_configuration_required"); this.name = "ProviderConfigurationError"; }
}

function localOrigin(value: unknown): boolean {
  if (typeof value !== "string") return false;
  try {
    const url = new URL(value);
    return ["http:", "https:"].includes(url.protocol) && !url.username && !url.password
      && (["localhost", "127.0.0.1", "[::1]"].includes(url.hostname) || url.hostname.endsWith(".invalid"));
  } catch { return false; }
}

export function createGenerationProviders(environment: object, fetcher: ProviderFetch = fetch): GenerationProviders {
  const env = environment as Record<string, unknown>;
  if (env.APP_MODE === "synthetic") {
    if (!localOrigin(env.ADULT_ORIGIN) || !localOrigin(env.VIEWER_ORIGIN)) throw new ProviderConfigurationError();
    return { text: new FixtureTextProvider(), speech: new FixtureSpeechProvider(),
      textProviderName: "synthetic-text-v1", speechProviderName: "synthetic-tone-v1",
      textCostUpperBoundMicros: 1_000, speechCostUpperBoundMicros: 2_000 };
  }
  const required = ["GENERATION_APPROVAL_VERSION", "AWS_REGION", "AWS_ACCESS_KEY_ID", "AWS_SECRET_ACCESS_KEY", "BEDROCK_MODEL_ID", "BEDROCK_PROJECT_ID", "POLLY_VOICE_ID"] as const;
  if (!["staging", "production"].includes(String(env.APP_MODE))
    || required.some((key) => typeof env[key] !== "string" || !env[key])
    || !/^[a-z]{2}-(?:gov-)?[a-z]+-\d$/.test(String(env.AWS_REGION))
    || !/^[A-Za-z0-9._:-]{1,200}$/.test(String(env.BEDROCK_MODEL_ID))
    || !/^[A-Za-z0-9_:/.-]{1,200}$/.test(String(env.BEDROCK_PROJECT_ID))
    || env.BEDROCK_PROJECT_ID === "default"
    || !/^[A-Z][A-Za-z]{1,40}$/.test(String(env.POLLY_VOICE_ID))
    || !["standard", "neural", "generative"].includes(String(env.POLLY_ENGINE))) throw new ProviderConfigurationError();
  const textCost = Number(env.TEXT_COST_UPPER_BOUND_MICROS);
  const speechCost = Number(env.SPEECH_COST_UPPER_BOUND_MICROS);
  if (![textCost, speechCost].every((cost) => Number.isSafeInteger(cost) && cost > 0)) throw new ProviderConfigurationError();
  const configuration: AwsGenerationConfiguration = {
    region: String(env.AWS_REGION), accessKeyId: String(env.AWS_ACCESS_KEY_ID), secretAccessKey: String(env.AWS_SECRET_ACCESS_KEY),
    ...(typeof env.AWS_SESSION_TOKEN === "string" && env.AWS_SESSION_TOKEN ? { sessionToken: env.AWS_SESSION_TOKEN } : {}),
    modelId: String(env.BEDROCK_MODEL_ID), projectId: String(env.BEDROCK_PROJECT_ID), voiceId: String(env.POLLY_VOICE_ID),
    speechEngine: env.POLLY_ENGINE as AwsGenerationConfiguration["speechEngine"],
    textCostUpperBoundMicros: textCost, speechCostUpperBoundMicros: speechCost,
  };
  return { text: new BedrockTextProvider(configuration, fetcher), speech: new PollySpeechProvider(configuration, fetcher),
    textProviderName: "aws-bedrock", speechProviderName: "aws-polly", textCostUpperBoundMicros: textCost, speechCostUpperBoundMicros: speechCost };
}
