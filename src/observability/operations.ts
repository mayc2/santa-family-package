import type { NativeSpan, NativeTracing } from "./index";

export type OperationName = "workflow.dispatch" | "workflow.fulfill" | "workflow.stage" | "refund.verify" | "refund.execute" | "retention.delete" | "notification.send" | "report.aggregate";
export type StageName = "dispatch" | "entitlement" | "text" | "pdf" | "audio" | "manifest" | "publish" | "refund" | "delete" | "email" | "report";
export type OperationErrorCode = "operation_failed" | "provider_failed" | "provider_rejected" | "provider_busy" | "provider_unknown" | "access_denied" | "state_conflict" | "budget_exhausted" | "content_invalid";
const NAMES = new Set<string>(["workflow.dispatch", "workflow.fulfill", "workflow.stage", "refund.verify", "refund.execute", "retention.delete", "notification.send", "report.aggregate"]);
const STAGES = new Set<string>(["dispatch", "entitlement", "text", "pdf", "audio", "manifest", "publish", "refund", "delete", "email", "report"]);
const CODES = new Set<string>(["operation_failed", "provider_failed", "provider_rejected", "provider_busy", "provider_unknown", "access_denied", "state_conflict", "budget_exhausted", "content_invalid"]);

/** Only closed diagnostic codes may cross a durable workflow error boundary. */
export class OperationError extends Error {
  readonly code: OperationErrorCode;
  constructor(code: OperationErrorCode) {
    const safe = CODES.has(code) ? code : "operation_failed";
    super(safe);
    this.name = "OperationError";
    this.code = safe;
  }
}

/** Native durable steps serialize errors, so match only our closed serialized codes. */
export function durableErrorCode(error: unknown): OperationErrorCode {
  if (error instanceof OperationError) return error.code;
  if (error instanceof Error) {
    const candidate = error.message.replace(/^(?:OperationError|NonRetryableError): /, "");
    if (CODES.has(candidate)) return candidate as OperationErrorCode;
  }
  return "operation_failed";
}

export interface OperationEvent {
  readonly event: "operation.completed";
  readonly operation: OperationName;
  readonly stage: StageName;
  readonly outcome: "succeeded" | "failed";
  readonly duration_ms: number;
  readonly correlation_id?: string;
  readonly error_code?: OperationErrorCode;
}

export interface ObservationOptions {
  readonly operation: OperationName;
  readonly stage: StageName;
  readonly correlationId?: string;
  readonly tracing: NativeTracing;
  readonly emit?: (event: OperationEvent) => void;
  readonly now?: () => number;
}

function tick(now: () => number): number {
  try { const value = now(); return Number.isFinite(value) ? value : 0; } catch { return 0; }
}

/** Returned data is never put in a span or log. The operation is invoked once. */
export async function observeOperation<T>(options: ObservationOptions, operation: () => Promise<T>): Promise<T> {
  const name: OperationName = NAMES.has(options.operation) ? options.operation : "workflow.stage";
  const stage: StageName = STAGES.has(options.stage) ? options.stage : "entitlement";
  const correlationId = options.correlationId && /^[a-f0-9]{64}$/.test(options.correlationId) ? options.correlationId : undefined;
  const now = options.now ?? (() => performance.now());
  const emit = options.emit ?? ((event: OperationEvent) => {
    const output = JSON.stringify(event);
    if (event.outcome === "failed") console.error(output); else console.log(output);
  });
  let execution: Promise<T> | undefined;
  const runOnce = (span?: NativeSpan): Promise<T> => {
    if (execution) return execution;
    execution = (async () => {
      const start = tick(now);
      let code: OperationErrorCode | undefined;
      try {
        try {
          span?.setAttribute("app.operation", name);
          span?.setAttribute("app.stage", stage);
          if (correlationId) span?.setAttribute("app.correlation_id", correlationId);
        } catch { /* Instrumentation cannot block accepted work. */ }
        return await operation();
      } catch (error) {
        code = error instanceof OperationError && CODES.has(error.code) ? error.code : "operation_failed";
        // No cause or original stack/message crosses this boundary.
        throw new OperationError(code);
      } finally {
        try { span?.setStatus?.({ code: code ? "error" : "ok" }); } catch { /* Best effort. */ }
        const event: OperationEvent = {
          event: "operation.completed", operation: name, stage,
          outcome: code ? "failed" : "succeeded",
          duration_ms: Math.max(0, Math.min(3_600_000, Math.round(tick(now) - start))),
          ...(correlationId ? { correlation_id: correlationId } : {}),
          ...(code ? { error_code: code } : {}),
        };
        try { emit(event); } catch { /* Durable state is independent of diagnostics. */ }
      }
    })();
    return execution;
  };
  try { return await options.tracing.enterSpan(name, runOnce); }
  catch { return runOnce(); }
}

export const untraced: NativeTracing = {
  enterSpan<T>(_name: string, callback: (span: NativeSpan) => T): T {
    return callback({ setAttribute() {} });
  },
};
