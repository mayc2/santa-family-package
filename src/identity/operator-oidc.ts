import type { OperatorAssertionVerifier, OperatorPolicy, VerifiedOperatorAssertion } from "./operator";
import { readBoundedJson, type ProviderFetch } from "../providers/http";

export interface OperatorAuthConfiguration {
  readonly schemaVersion: 1;
  readonly approvalRef: string;
  readonly issuer: string;
  readonly audience: string;
  readonly jwksUrl: string;
  readonly allowedSubjects: readonly string[];
  readonly allowedClientIds: readonly string[];
  readonly requiredAcr: string;
  readonly requiredScope: string;
  readonly maxTokenLifetimeSeconds: number;
  readonly maxAuthenticationAgeSeconds: number;
  readonly jwksCacheSeconds: number;
  readonly clockSkewSeconds: number;
}
export interface ConfiguredOperatorAccess {
  readonly verifier: OperatorAssertionVerifier;
  readonly policy: OperatorPolicy;
}
export interface OperatorVerifierDependencies {
  readonly fetcher?: ProviderFetch;
  readonly clock?: () => number;
}

type Json = Record<string, unknown>;
interface VerificationKey { readonly key: CryptoKey; readonly signatureBytes: number }
const SAFE_ID = /^[A-Za-z0-9][A-Za-z0-9_.:-]{0,127}$/;
const MAX_TOKEN = 12_000;
function object(value: unknown): Json | null { return value !== null && typeof value === "object" && !Array.isArray(value) ? value as Json : null; }
function bounded(value: unknown, maximum = 256): value is string { return typeof value === "string" && value.length > 0 && value.length <= maximum && !/[\s\u0000-\u001f\u007f]/.test(value); }
function integers(value: unknown, minimum: number, maximum: number): value is number { return typeof value === "number" && Number.isSafeInteger(value) && value >= minimum && value <= maximum; }
function list(value: unknown): value is readonly string[] { return Array.isArray(value) && value.length > 0 && value.length <= 20 && value.every(item => bounded(item)) && new Set(value).size === value.length; }
function date(value: unknown): value is number { return integers(value, 0, Math.floor(Number.MAX_SAFE_INTEGER / 1_000)); }

function checkedConfiguration(value: unknown): OperatorAuthConfiguration | null {
  const config = object(value);
  if (!config || config.schemaVersion !== 1 || typeof config.approvalRef !== "string" || !SAFE_ID.test(config.approvalRef)
    || !bounded(config.issuer, 512) || !bounded(config.jwksUrl, 512) || !bounded(config.audience)
    || !list(config.allowedSubjects) || !list(config.allowedClientIds) || !bounded(config.requiredAcr)
    || !bounded(config.requiredScope, 128) || !/^[A-Za-z0-9:._/-]+$/.test(config.requiredScope)
    || !integers(config.maxTokenLifetimeSeconds, 30, 300) || !integers(config.maxAuthenticationAgeSeconds, 30, 300)
    || !integers(config.jwksCacheSeconds, 5, 300) || !integers(config.clockSkewSeconds, 0, 30)) return null;
  try {
    const issuer = new URL(config.issuer);
    const jwks = new URL(config.jwksUrl);
    if (issuer.protocol !== "https:" || issuer.username || issuer.password || issuer.search || issuer.hash
      || jwks.origin !== issuer.origin || jwks.username || jwks.password || jwks.search || jwks.hash
      || jwks.protocol !== "https:" || !jwks.pathname || jwks.pathname === "/"
      || issuer.port || ["localhost", "127.0.0.1", "[::1]"].includes(issuer.hostname)
      || /^\d+(?:\.\d+){3}$/.test(issuer.hostname) || issuer.hostname.includes(":")) return null;
  } catch { return null; }
  return config as unknown as OperatorAuthConfiguration;
}

function decode(segment: string, maximum: number): Uint8Array<ArrayBuffer> | null {
  if (!segment || segment.length > Math.ceil(maximum * 4 / 3) || !/^[A-Za-z0-9_-]+$/.test(segment) || segment.length % 4 === 1) return null;
  try {
    const binary = atob(segment.replace(/-/g, "+").replace(/_/g, "/") + "=".repeat((4 - segment.length % 4) % 4));
    if (binary.length > maximum || btoa(binary).replace(/=+$/, "").replace(/\+/g, "-").replace(/\//g, "_") !== segment) return null;
    return Uint8Array.from(binary, char => char.charCodeAt(0));
  } catch { return null; }
}
function decodeObject(segment: string, maximum: number): Json | null {
  const bytes = decode(segment, maximum);
  if (!bytes) return null;
  try { return object(JSON.parse(new TextDecoder("utf-8", {fatal:true,ignoreBOM:false}).decode(bytes))); }
  catch { return null; }
}

/**
 * Narrow RFC 9068 access-token verifier. OIDC ID tokens, token-directed keys,
 * alternate algorithms, stale MFA and missing approval configuration are denied.
 * The configured issuer's ACR/AMR issuance semantics still require actual review.
 */
export class OidcOperatorAssertionVerifier implements OperatorAssertionVerifier {
  readonly mode = "approved" as const;
  private readonly configuration: OperatorAuthConfiguration;
  private readonly fetcher: ProviderFetch;
  private readonly clock: () => number;
  private keys: ReadonlyMap<string, VerificationKey> = new Map();
  private cacheUntil = 0;
  private loading: Promise<void> | null = null;

  constructor(configuration: OperatorAuthConfiguration, dependencies: OperatorVerifierDependencies = {}) {
    const checked = checkedConfiguration(configuration);
    if (!checked) throw new Error("operator_configuration_invalid");
    // Copy private policy so caller mutation cannot broaden an existing verifier.
    this.configuration = Object.freeze({...checked,allowedSubjects:Object.freeze([...checked.allowedSubjects]),allowedClientIds:Object.freeze([...checked.allowedClientIds])});
    this.fetcher = dependencies.fetcher ?? fetch;
    this.clock = dependencies.clock ?? Date.now;
  }

  private now(): number {
    const value = this.clock();
    if (!Number.isSafeInteger(value) || value < 0) throw new Error("operator_clock_invalid");
    return value;
  }

  private claims(payload: Json, now: number): VerifiedOperatorAssertion | null {
    const config = this.configuration;
    const audience = Array.isArray(payload.aud) && payload.aud.length === 1 ? payload.aud[0] : payload.aud;
    if (payload.iss !== config.issuer || audience !== config.audience
      || !bounded(payload.sub) || !config.allowedSubjects.includes(payload.sub)
      || !bounded(payload.client_id) || !config.allowedClientIds.includes(payload.client_id) || !bounded(payload.jti)
      || payload.acr !== config.requiredAcr || !Array.isArray(payload.amr) || payload.amr.length > 16
      || !payload.amr.every(item => bounded(item, 64)) || !payload.amr.includes("mfa")
      || typeof payload.scope !== "string" || payload.scope.length > 2_048 || !payload.scope.split(" ").includes(config.requiredScope)
      || !date(payload.iat) || !date(payload.exp) || !date(payload.auth_time)
      || payload.exp <= payload.iat || payload.exp - payload.iat > config.maxTokenLifetimeSeconds
      || payload.auth_time > payload.iat || payload.iat * 1_000 > now + config.clockSkewSeconds * 1_000
      || payload.auth_time * 1_000 > now + config.clockSkewSeconds * 1_000
      || (payload.nbf !== undefined && (!date(payload.nbf) || payload.nbf >= payload.exp || payload.nbf * 1_000 > now + config.clockSkewSeconds * 1_000))) return null;
    const expiresAt = Math.min(payload.exp * 1_000, (payload.auth_time + config.maxAuthenticationAgeSeconds) * 1_000);
    if (!Number.isSafeInteger(expiresAt) || expiresAt <= now) return null;
    return {subject:payload.sub,issuer:config.issuer,audience:config.audience,expiresAt,mfaVerified:true};
  }

  private async refresh(): Promise<void> {
    if (this.loading) return this.loading;
    if (this.cacheUntil > this.now()) return;
    this.loading = (async () => {
      // Never continue with stale keys after a failed refresh. A short negative cache
      // and single-flight refresh prevent unknown key IDs causing a request loop.
      this.keys = new Map();
      this.cacheUntil = this.now() + 5_000;
      try {
        const response = await this.fetcher(this.configuration.jwksUrl, {
          method:"GET",headers:{Accept:"application/json"},redirect:"error",signal:AbortSignal.timeout(5_000),
        });
        if (!response.ok || response.redirected) return;
        const document = object(await readBoundedJson(response, 32_768));
        if (!document || !Array.isArray(document.keys) || document.keys.length < 1 || document.keys.length > 16) return;
        const seen = new Set<string>();
        const keys = new Map<string,VerificationKey>();
        for (const raw of document.keys) {
          const key = object(raw);
          if (!key || typeof key.kid !== "string" || !SAFE_ID.test(key.kid) || seen.has(key.kid)) return;
          seen.add(key.kid);
          if (key.kty !== "RSA" || (key.alg !== undefined && key.alg !== "RS256") || (key.use !== undefined && key.use !== "sig")
            || (key.key_ops !== undefined && (!Array.isArray(key.key_ops) || key.key_ops.length !== 1 || key.key_ops[0] !== "verify"))
            || ["d","p","q","dp","dq","qi","oth"].some(field => Object.hasOwn(key,field))
            || typeof key.n !== "string" || key.e !== "AQAB") continue;
          const modulus = decode(key.n, 512);
          if (!modulus || ![256,384,512].includes(modulus.length) || (modulus[0]! & 0x80) === 0) continue;
          const imported = await crypto.subtle.importKey("jwk", {kty:"RSA",alg:"RS256",n:key.n,e:"AQAB",ext:false,key_ops:["verify"]},
            {name:"RSASSA-PKCS1-v1_5",hash:"SHA-256"},false,["verify"]);
          keys.set(key.kid,{key:imported,signatureBytes:modulus.length});
        }
        this.keys=keys;
        this.cacheUntil=this.now()+this.configuration.jwksCacheSeconds*1_000;
      } catch { /* No raw assertion, provider response or exception reaches output. */ }
    })();
    try { await this.loading; } finally { this.loading=null; }
  }

  async verify(assertion: string): Promise<VerifiedOperatorAssertion | null> {
    try {
      if (typeof assertion !== "string" || assertion.length > MAX_TOKEN) return null;
      const parts=assertion.split(".");
      if(parts.length!==3) return null;
      const [encodedHeader,encodedPayload,encodedSignature]=parts as [string,string,string];
      const header=decodeObject(encodedHeader,1_024);const payload=decodeObject(encodedPayload,7_000);
      if(!header || !payload || Object.keys(header).some(field=>!["alg","typ","kid"].includes(field))
        || header.alg!=="RS256" || !["at+jwt","application/at+jwt"].includes(String(header.typ).toLowerCase())
        || typeof header.kid!=="string" || !SAFE_ID.test(header.kid) || !this.claims(payload,this.now())) return null;
      const signature=decode(encodedSignature,512);if(!signature)return null;
      await this.refresh();
      const key=this.keys.get(header.kid);
      if(!key || signature.length!==key.signatureBytes) return null;
      const valid=await crypto.subtle.verify("RSASSA-PKCS1-v1_5",key.key,signature,new TextEncoder().encode(`${encodedHeader}.${encodedPayload}`));
      return valid ? this.claims(payload,this.now()) : null;
    } catch { return null; }
  }
}

const configuredAccess = new WeakMap<object,{source:string;access:ConfiguredOperatorAccess}>();

/** Construction has no network effect; missing/invalid private configuration denies access. */
export function createConfiguredOperatorAccess(environment: object, dependencies: OperatorVerifierDependencies = {}): ConfiguredOperatorAccess | undefined {
  if (!["staging","production"].includes(String(Reflect.get(environment,"APP_MODE")))) return undefined;
  const source:unknown=Reflect.get(environment,"OPERATOR_AUTH_CONFIG");
  if(typeof source!=="string" || source.length>16_384) return undefined;
  const cached=configuredAccess.get(environment);
  if(!dependencies.fetcher && !dependencies.clock && cached?.source===source)return cached.access;
  try {
    const config=checkedConfiguration(JSON.parse(source));if(!config)return undefined;
    const access:ConfiguredOperatorAccess={verifier:new OidcOperatorAssertionVerifier(config,dependencies),
      policy:Object.freeze({mode:"production",issuer:config.issuer,audience:config.audience,allowedSubjects:Object.freeze([...config.allowedSubjects])})};
    if(!dependencies.fetcher && !dependencies.clock)configuredAccess.set(environment,{source,access});
    return access;
  } catch { return undefined; }
}
