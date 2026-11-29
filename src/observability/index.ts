/** Application-owned telemetry. Provider-generated attributes need a separate inventory. */
export type ServiceName = "adult-api" | "viewer";
const ROUTE_TEMPLATES = {
  health: "/health", "not-found": "unmatched", page: "/page", asset: "/static-asset",
  config: "/api/config", checkout: "/api/checkout", "checkout-return": "/api/checkout/return",
  "fixture-payment": "/api/fixtures/checkout/pay", session: "/api/session", "otp-request": "/api/auth/otp/request",
  "otp-verify": "/api/auth/otp/verify", logout: "/api/auth/logout", account: "/api/account/orders",
  order: "/api/orders/:id", draft: "/api/orders/:id/draft", submit: "/api/orders/:id/submit",
  correction: "/api/orders/:id/corrections", share: "/api/orders/:id/sharing", help: "/api/orders/:id/help",
  download: "/api/orders/:id/assets/:slot/:kind", helper: "/api/helper/claim", "payment-webhook": "/api/webhooks/stripe",
  "mail-webhook": "/api/webhooks/resend", "viewer-redeem": "/api/presentation/redeem",
  presentation: "/api/presentation", "viewer-download": "/api/presentation/assets/:slot/:kind",
  operator: "/api/operator/:action", monitor: "/api/monitor/heartbeat", authority: "/api/orders/:id/authority",
  rights: "/api/account/rights", preferences: "/api/account/preferences",
} as const;
export type RouteName = keyof typeof ROUTE_TEMPLATES;
type Outcome = "success" | "client_error" | "server_error";
type AttributeValue = string | number | boolean;

export interface NativeSpan {
  setAttribute(key: string, value: AttributeValue): unknown;
  setStatus?(status: { code: "ok" | "error" }): unknown;
  spanContext?(): { traceId: string; spanId: string; traceFlags: number };
}

/** Matches the native Workers API without installing a second tracing SDK. */
export interface NativeTracing {
  enterSpan<T>(name: string, callback: (span: NativeSpan) => T): T;
}

export interface TraceContext {
  readonly traceId: string;
  readonly spanId: string;
  readonly traceFlags: number;
}

export interface TelemetryRecord {
  readonly event: "request.completed";
  readonly attributes: Readonly<Record<string, AttributeValue>>;
  readonly trace_id?: string;
  readonly span_id?: string;
}

export interface RequestObservation {
  readonly service: ServiceName;
  readonly route: RouteName;
  readonly method: string;
  readonly tracing: NativeTracing;
  readonly emit?: (record: TelemetryRecord) => void;
  readonly now?: () => number;
}

const METHODS = new Set(["GET", "HEAD", "POST", "PUT", "PATCH", "DELETE", "OPTIONS"]);
const SERVICES = new Set<string>(["adult-api", "viewer"]);
const ROUTES = new Set<string>(Object.values(ROUTE_TEMPLATES));
const OUTCOMES = new Set<string>(["success", "client_error", "server_error"]);

/** Closed values prevent a permitted key from carrying user-controlled content. */
export function safeAttributes(input: Readonly<Record<string, unknown>>): Record<string, AttributeValue> {
  const output: Record<string, AttributeValue> = {};
  for (const [key, value] of Object.entries(input)) {
    if (key === "service.name" && typeof value === "string" && SERVICES.has(value)) output[key] = value;
    if (key === "http.route" && typeof value === "string" && ROUTES.has(value)) output[key] = value;
    if (key === "http.request.method" && typeof value === "string" && (METHODS.has(value) || value === "OTHER")) output[key] = value;
    if (key === "app.outcome" && typeof value === "string" && OUTCOMES.has(value)) output[key] = value;
    if (key === "app.error.code" && value === "internal_error") output[key] = value;
    if (key === "http.response.status_code" && typeof value === "number" && Number.isInteger(value) && value >= 100 && value <= 599) output[key] = value;
    if (key === "app.duration_ms" && typeof value === "number" && Number.isFinite(value) && value >= 0 && value <= 300_000) output[key] = value;
  }
  return output;
}

function validHexId(value: unknown, length: number): value is string {
  return typeof value === "string" && value.length === length && /^[0-9a-f]+$/.test(value) && !/^0+$/.test(value);
}

export function validTraceContext(value: unknown): value is TraceContext {
  if (typeof value !== "object" || value === null) return false;
  const candidate = value as Partial<TraceContext>;
  return validHexId(candidate.traceId, 32) && validHexId(candidate.spanId, 16)
    && typeof candidate.traceFlags === "number" && Number.isInteger(candidate.traceFlags)
    && candidate.traceFlags >= 0 && candidate.traceFlags <= 255;
}

function contextOf(span: NativeSpan | undefined): TraceContext | undefined {
  try {
    const context = span?.spanContext?.();
    return validTraceContext(context) ? context : undefined;
  } catch {
    return undefined;
  }
}

function annotate(span: NativeSpan | undefined, attributes: Readonly<Record<string, AttributeValue>>): void {
  for (const [key, value] of Object.entries(attributes)) {
    try { span?.setAttribute(key, value); } catch { /* Telemetry cannot change a business result. */ }
  }
}

function defaultEmit(record: TelemetryRecord): void {
  const output = JSON.stringify(record);
  if (record.attributes["app.outcome"] === "server_error") console.error(output);
  else console.log(output);
}

function time(now: () => number): number {
  try {
    const value = now();
    return Number.isFinite(value) ? value : 0;
  } catch {
    return 0;
  }
}

/**
 * Wrap one HTTP operation with a native span and one bounded structured event.
 * The operation runs at most once even if the tracer or log sink fails.
 * No request object, body, URL, headers, raw exception, or identity is accepted.
 */
export async function observeRequest(options: RequestObservation, operation: () => Promise<Response>): Promise<Response> {
  const now = options.now ?? (() => performance.now());
  const base = safeAttributes({
    "service.name": options.service,
    "http.route": Object.hasOwn(ROUTE_TEMPLATES, options.route) ? ROUTE_TEMPLATES[options.route] : "unmatched",
    "http.request.method": METHODS.has(options.method) ? options.method : "OTHER",
  });
  let execution: Promise<Response> | undefined;
  const runOnce = (span?: NativeSpan): Promise<Response> => {
    if (execution) return execution;
    execution = (async () => {
      const start = time(now);
      annotate(span, base);
      let response: Response;
      try {
        response = await operation();
      } catch {
        // Raw exception text can contain names, provider payloads or bearer tokens.
        response = new Response(options.method === "HEAD" ? null : JSON.stringify({ error: "Internal server error" }), {
          status: 500,
          headers: {
            "Content-Type": "application/json; charset=utf-8",
            "Cache-Control": "no-store",
            "Content-Security-Policy": "default-src 'none'; frame-ancestors 'none'",
            "Referrer-Policy": "no-referrer",
            "X-Content-Type-Options": "nosniff",
            "X-Robots-Tag": "noindex, noarchive",
          },
        });
      }
      const outcome: Outcome = response.status >= 500 ? "server_error" : response.status >= 400 ? "client_error" : "success";
      const attributes = safeAttributes({
        ...base,
        "http.response.status_code": response.status,
        "app.outcome": outcome,
        "app.duration_ms": Math.max(0, Math.min(300_000, Math.round(time(now) - start))),
        ...(outcome === "server_error" ? { "app.error.code": "internal_error" } : {}),
      });
      annotate(span, attributes);
      try { span?.setStatus?.({ code: outcome === "server_error" ? "error" : "ok" }); } catch { /* Best effort. */ }
      const context = contextOf(span);
      const record: TelemetryRecord = {
        event: "request.completed",
        attributes,
        ...(context ? { trace_id: context.traceId, span_id: context.spanId } : {}),
      };
      try { (options.emit ?? defaultEmit)(record); } catch { /* A failed sink must not repeat work. */ }
      return response;
    })();
    return execution;
  };
  try {
    return await options.tracing.enterSpan("http.request", runOnce);
  } catch {
    return runOnce();
  }
}

/**
 * Build only a W3C traceparent for an approved HTTPS destination.
 * The context must come from a server-created span. Public request headers,
 * baggage and tracestate are never copied. This function makes no network call.
 */
export function traceHeadersForDestination(
  destination: string,
  allowedOrigins: readonly string[],
  context: TraceContext | undefined,
): Headers {
  const headers = new Headers();
  if (!validTraceContext(context)) return headers;
  try {
    const url = new URL(destination);
    if (url.protocol !== "https:" || url.username || url.password || !allowedOrigins.includes(url.origin)) return headers;
    const flags = (context.traceFlags & 1).toString(16).padStart(2, "0");
    headers.set("traceparent", `00-${context.traceId}-${context.spanId}-${flags}`);
  } catch { /* Invalid destinations receive no context. */ }
  return headers;
}
