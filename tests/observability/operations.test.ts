import { describe, expect, it } from "vitest";
import { observeOperation, OperationError, untraced, type OperationEvent } from "../../src/observability/operations";
import type { NativeTracing } from "../../src/observability/index";

describe("durable-operation diagnostics", () => {
  it("does not emit provider payloads, child content, or arbitrary identifiers", async () => {
    const events: OperationEvent[] = [];
    const payload = { child: "Fictional Child Sentinel", letter: "Private generated content" };
    const result = await observeOperation({ operation: "workflow.stage", stage: "text", tracing: untraced, correlationId: "private-email@example.invalid", emit: event => events.push(event) }, async () => payload);
    expect(result).toBe(payload);
    expect(events[0]).not.toHaveProperty("correlation_id");
    expect(JSON.stringify(events)).not.toContain("Fictional");
    expect(JSON.stringify(events)).not.toContain("Private");
  });
  it("retains an opaque correlation value across independently traced stages", async () => {
    const events: OperationEvent[] = [];
    const correlationId = "f".repeat(64);
    for (const stage of ["text", "pdf", "audio"] as const) {
      await observeOperation({ operation: "workflow.stage", stage, correlationId, tracing: untraced, emit: event => events.push(event) }, async () => true);
    }
    expect(events.map(event => event.correlation_id)).toEqual([correlationId, correlationId, correlationId]);
  });
  it("keeps unknown external outcomes distinct without persisting raw exceptions", async () => {
    const events: OperationEvent[] = [];
    await expect(observeOperation({ operation: "workflow.stage", stage: "audio", tracing: untraced, emit: event => events.push(event) }, async () => { throw new OperationError("provider_unknown"); })).rejects.toMatchObject({ message: "provider_unknown" });
    expect(events[0]?.error_code).toBe("provider_unknown");
    await expect(observeOperation({ operation: "workflow.stage", stage: "text", tracing: untraced, emit: event => events.push(event) }, async () => { throw new Error("Private child and token sentinel"); })).rejects.toMatchObject({ message: "operation_failed" });
    expect(JSON.stringify(events)).not.toContain("sentinel");
  });
  it("does not repeat an irreversible callback when tracing throws after invoking it", async () => {
    let calls = 0;
    const tracing: NativeTracing = { enterSpan(_name, callback) { callback({ setAttribute() {} }); throw new Error("sink unavailable"); } };
    const result = await observeOperation({ operation: "refund.execute", stage: "refund", tracing, emit() { throw new Error("logging unavailable"); } }, async () => { calls++; await Promise.resolve(); return { reference: "synthetic-refund" }; });
    expect(calls).toBe(1);
    expect(result.reference).toBe("synthetic-refund");
  });
  it("keeps failed callbacks failed without invoking them again", async () => {
    let calls = 0;
    await expect(observeOperation({ operation: "workflow.stage", stage: "manifest", tracing: untraced, emit() {} }, async () => { calls++; throw new OperationError("content_invalid"); })).rejects.toMatchObject({ code: "content_invalid" });
    expect(calls).toBe(1);
  });
});
