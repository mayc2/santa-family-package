export type RuntimeMode = "synthetic" | "staging" | "production";

export interface RuntimeConfiguration {
  readonly mode: RuntimeMode;
  readonly adultOrigin: string;
  readonly viewerOrigin: string;
  readonly secureCookies: boolean;
  readonly salesEnabled: boolean;
  readonly childDataApproved: boolean;
  readonly providersApproved: boolean;
  readonly identityPepper: string;
}

export class ConfigurationError extends Error {
  constructor(readonly code: string) { super(code); this.name = "ConfigurationError"; }
}

// Public deterministic fixture value; never accepted in a deployed environment.
export const SYNTHETIC_IDENTITY_PEPPER = "be85d9ed070e21b2070c241663b332dd502558efdf82827ad66b2abd9a7d8b51";

function field(input: object, key: string): unknown { return Reflect.get(input, key) as unknown; }

function origin(value: unknown, mode: RuntimeMode): string {
  if (typeof value !== "string") throw new ConfigurationError("origin_missing");
  let parsed: URL;
  try { parsed = new URL(value); } catch { throw new ConfigurationError("origin_invalid"); }
  if (parsed.origin !== value || parsed.username || parsed.password) throw new ConfigurationError("origin_invalid");
  if (mode !== "synthetic" && parsed.protocol !== "https:") throw new ConfigurationError("https_required");
  if (mode === "synthetic" && !["localhost", "127.0.0.1", "[::1]"].includes(parsed.hostname) && !parsed.hostname.endsWith(".invalid")) {
    throw new ConfigurationError("synthetic_origin_required");
  }
  return parsed.origin;
}

/** Missing deployment evidence blocks sales without erasing existing obligations. */
export function loadRuntimeConfiguration(input: object): RuntimeConfiguration {
  const mode = field(input, "APP_MODE");
  if (mode !== "synthetic" && mode !== "staging" && mode !== "production") throw new ConfigurationError("mode_missing");
  const adultOrigin = origin(field(input, "ADULT_ORIGIN"), mode);
  const viewerOrigin = origin(field(input, "VIEWER_ORIGIN"), mode);
  if (adultOrigin === viewerOrigin) throw new ConfigurationError("separate_origins_required");
  let gates: Record<string, unknown> = {};
  const gateSource = field(input, "RELEASE_GATES");
  if (typeof gateSource === "string") {
    try {
      const parsed: unknown = JSON.parse(gateSource);
      if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) gates = parsed as Record<string, unknown>;
    } catch { throw new ConfigurationError("release_gates_invalid"); }
  }
  const synthetic = mode === "synthetic";
  const rawPepper = field(input, "IDENTITY_PEPPER");
  const identityPepper = synthetic ? SYNTHETIC_IDENTITY_PEPPER : rawPepper;
  if (typeof identityPepper !== "string" || !/^[a-f0-9]{64}$/.test(identityPepper)
      || (!synthetic && (identityPepper === SYNTHETIC_IDENTITY_PEPPER || /^([a-f0-9])\1+$/.test(identityPepper)))) {
    throw new ConfigurationError("identity_secret_missing");
  }
  const allGates = ["entity", "childData", "providers", "quality", "identity", "capacity", "operations", "release"].every(key => gates[key] === true);
  return {
    mode, adultOrigin, viewerOrigin, identityPepper,
    secureCookies: new URL(adultOrigin).protocol === "https:",
    salesEnabled: synthetic || (mode === "production" && field(input, "LIVE_SALES_ENABLED") === "true" && allGates),
    childDataApproved: synthetic || gates.childData === true,
    providersApproved: !synthetic && gates.providers === true,
  };
}
