import { describe, expect, it } from "vitest";
import {
  observeRequest, safeAttributes, traceHeadersForDestination, validTraceContext,
  type NativeSpan, type NativeTracing, type TelemetryRecord,
} from "../../src/observability/index";

const CONTEXT = { traceId: "1234567890abcdef1234567890abcdef", spanId: "1234567890abcdef", traceFlags: 1 };
const SENTINEL = "Fictional-Child-Zebra parent@example.invalid secret-bearer-123";

function capture() {
  const attributes: Record<string, unknown> = {};
  const names: string[] = [];
  const statuses: unknown[] = [];
  const records: TelemetryRecord[] = [];
  const span: NativeSpan = {
    setAttribute(key, value) { attributes[key] = value; },
    setStatus(status) { statuses.push(status); },
    spanContext() { return CONTEXT; },
  };
  const tracing: NativeTracing = { enterSpan(name, callback) { names.push(name); return callback(span); } };
  return { attributes, names, statuses, records, span, tracing, emit: (record: TelemetryRecord) => { records.push(record); } };
}

describe("application telemetry", () => {
  it("records one fixed span and bounded route, outcome and duration attributes", async () => {
    const captured = capture();
    const times = [10, 26];
    const response = await observeRequest({ service: "adult-api", route: "health", method: "GET", ...captured, now: () => times.shift() ?? 26 }, async () => new Response("ok"));
    expect(response.status).toBe(200);
    expect(captured.names).toEqual(["http.request"]);
    expect(captured.records).toHaveLength(1);
    expect(captured.records[0]).toEqual({
      event: "request.completed", trace_id: CONTEXT.traceId, span_id: CONTEXT.spanId,
      attributes: { "service.name": "adult-api", "http.route": "/health", "http.request.method": "GET", "http.response.status_code": 200, "app.outcome": "success", "app.duration_ms": 16 },
    });
  });

  it("drops unknown keys and user content even under an allowed attribute key", () => {
    const attributes = safeAttributes({
      "service.name": SENTINEL, "http.route": `/family/${SENTINEL}`, "http.request.method": SENTINEL,
      "app.outcome": SENTINEL, "app.error.code": SENTINEL, "http.response.status_code": SENTINEL,
      "url.full": `https://example.invalid/?token=${SENTINEL}`, "email": SENTINEL, "order_id": SENTINEL,
      "child.name": SENTINEL, "exception.message": SENTINEL, "baggage": SENTINEL,
      "app.duration_ms": Number.POSITIVE_INFINITY,
    });
    expect(attributes).toEqual({});
    expect(JSON.stringify(attributes)).not.toContain(SENTINEL);
  });

  it("does not emit raw exceptions or raw methods and returns a generic failure", async () => {
    const captured = capture();
    const response = await observeRequest({ service: "viewer", route: "not-found", method: SENTINEL, ...captured }, async () => { throw new Error(SENTINEL); });
    expect(response.status).toBe(500);
    expect(response.headers.get("cache-control")).toBe("no-store");
    expect(response.headers.get("referrer-policy")).toBe("no-referrer");
    expect(await response.json()).toEqual({ error: "Internal server error" });
    expect(captured.attributes["http.request.method"]).toBe("OTHER");
    expect(captured.attributes["app.error.code"]).toBe("internal_error");
    expect(captured.statuses).toEqual([{ code: "error" }]);
    expect(JSON.stringify(captured)).not.toContain(SENTINEL);
  });

  it("records expected client failures without turning them into server errors", async () => {
    const captured = capture();
    const response = await observeRequest({ service: "viewer", route: "not-found", method: "GET", ...captured }, async () => new Response(null, { status: 404 }));
    expect(response.status).toBe(404);
    expect(captured.attributes["app.outcome"]).toBe("client_error");
    expect(captured.attributes).not.toHaveProperty("app.error.code");
  });

  it("does not execute business work twice when a tracer fails after invoking it", async () => {
    const captured = capture();
    let calls = 0;
    const tracing: NativeTracing = { enterSpan(_name, callback) { callback(captured.span); throw new Error(SENTINEL); } };
    const response = await observeRequest({ service: "adult-api", route: "health", method: "GET", tracing, emit: captured.emit }, async () => { calls++; await Promise.resolve(); return new Response("result"); });
    expect(calls).toBe(1);
    expect(await response.text()).toBe("result");
    expect(captured.records).toHaveLength(1);
  });

  it("keeps the business result when telemetry is unavailable before invocation", async () => {
    const tracing: NativeTracing = { enterSpan() { throw new Error(SENTINEL); } };
    let calls = 0;
    const response = await observeRequest({ service: "adult-api", route: "health", method: "GET", tracing, emit() { throw new Error(SENTINEL); } }, async () => { calls++; return new Response("result"); });
    expect(calls).toBe(1);
    expect(await response.text()).toBe("result");
  });

  it("omits invalid context and tolerates broken span attributes and clocks", async () => {
    const records: TelemetryRecord[] = [];
    const tracing: NativeTracing = { enterSpan(_name, callback) { return callback({
      setAttribute() { throw new Error(SENTINEL); }, setStatus() { throw new Error(SENTINEL); },
      spanContext() { return { traceId: SENTINEL, spanId: SENTINEL, traceFlags: 1 }; },
    }); } };
    const response = await observeRequest({ service: "adult-api", route: "health", method: "GET", tracing, emit: record => records.push(record), now() { throw new Error(SENTINEL); } }, async () => new Response("ok"));
    expect(response.status).toBe(200);
    expect(records[0]).not.toHaveProperty("trace_id");
    expect(records[0]?.attributes["app.duration_ms"]).toBe(0);
    expect(JSON.stringify(records)).not.toContain(SENTINEL);
  });

  it("does not share telemetry state across concurrent requests", async () => {
    const left = capture();
    const right = capture();
    await Promise.all([
      observeRequest({ service: "adult-api", route: "health", method: "GET", ...left }, async () => { await Promise.resolve(); return new Response("ok"); }),
      observeRequest({ service: "viewer", route: "not-found", method: "POST", ...right }, async () => new Response(null, { status: 404 })),
    ]);
    expect(left.records[0]?.attributes["service.name"]).toBe("adult-api");
    expect(left.records[0]?.attributes["http.response.status_code"]).toBe(200);
    expect(right.records[0]?.attributes["service.name"]).toBe("viewer");
    expect(right.records[0]?.attributes["http.response.status_code"]).toBe(404);
  });
});

describe("trusted trace propagation", () => {
  it("builds only traceparent for an exact approved HTTPS origin", () => {
    const headers = traceHeadersForDestination("https://internal.example.invalid/work", ["https://internal.example.invalid"], CONTEXT);
    expect([...headers]).toEqual([["traceparent", `00-${CONTEXT.traceId}-${CONTEXT.spanId}-01`]]);
    expect(headers.has("baggage")).toBe(false);
    expect(headers.has("tracestate")).toBe(false);
  });

  it.each([
    "http://internal.example.invalid/work", "https://other.example.invalid/work",
    "https://internal.example.invalid.evil.invalid/work", "https://name:password@internal.example.invalid/work",
    "https://internal.example.invalid:444/work", "not a URL",
  ])("withholds context from an unapproved destination: %s", destination => {
    expect([...traceHeadersForDestination(destination, ["https://internal.example.invalid"], CONTEXT)]).toEqual([]);
  });

  it.each([
    undefined, null, {}, { ...CONTEXT, traceId: "0".repeat(32) }, { ...CONTEXT, spanId: "0".repeat(16) },
    { ...CONTEXT, traceId: SENTINEL }, { ...CONTEXT, traceFlags: Number.NaN }, { ...CONTEXT, traceFlags: 256 },
  ])("rejects missing or invalid span context", candidate => {
    expect(validTraceContext(candidate)).toBe(false);
  });
});
