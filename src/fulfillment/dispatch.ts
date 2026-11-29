import { tracing } from "cloudflare:workers";
import type { RevisionRecord } from "../domain/order-types";
import { OrderLedger } from "../storage/index";
import { observeOperation } from "../observability/operations";
import { sha256 } from "../worker-api/http";

/** A lost response leaves an uncertain action, repaired by the independent scanner. */
export async function dispatchFulfillment(env: AdultApiEnv, revision: RevisionRecord): Promise<{ dispatched: boolean }> {
  const ledger = new OrderLedger(env.ORDER_DB);
  const actionKey = `fulfill:${revision.id}`;
  return observeOperation({ operation: "workflow.dispatch", stage: "dispatch", tracing,
    correlationId: await sha256(`${revision.orderId}:${revision.id}`) }, async () => {
    const leaseToken = crypto.randomUUID();
    const claim = await ledger.claimAction({ actionKey, leaseToken, now: Date.now(), leaseMs: 30_000 });
    if (claim.status === "rejected") return { dispatched: false };
    let confirmed = false;
    try {
      await env.FULFILLMENT.create({ id: revision.workflowId, params: {
        orderId: revision.orderId, revisionId: revision.id, deletionGeneration: revision.deletionGeneration,
      } });
      confirmed = true;
    } catch {
      try { await (await env.FULFILLMENT.get(revision.workflowId)).status(); confirmed = true; }
      catch { /* Ambiguous dispatch remains leased until independent reconciliation. */ }
    }
    if (confirmed) await ledger.completeAction({ actionKey, leaseToken, now: Date.now() });
    return { dispatched: confirmed };
  });
}

export async function dispatchPendingFulfillment(env: AdultApiEnv, limit = 25): Promise<{ dispatched: number }> {
  const ledger = new OrderLedger(env.ORDER_DB);
  await ledger.markExpiredActionLeases(Date.now());
  let dispatched = 0;
  for (const action of await ledger.listDueActions(Date.now(), limit)) {
    if (action.kind !== "fulfill" || !action.revisionId) continue;
    const revision = await ledger.getRevision(action.revisionId);
    if (!revision) continue;
    if (action.state === "unknown") {
      try {
        await (await env.FULFILLMENT.get(revision.workflowId)).status();
        await ledger.reconcileAction({ actionKey: action.actionKey, outcome: "completed", now: Date.now() });
        continue;
      } catch {
        // Creating the SAME durable instance ID is safe even when existence is uncertain.
        // The immutable revision can never dispatch a second workflow ID.
        await ledger.reconcileAction({ actionKey: action.actionKey, outcome: "retry", now: Date.now() });
      }
    }
    if ((await dispatchFulfillment(env, revision)).dispatched) dispatched++;
  }
  return { dispatched };
}
