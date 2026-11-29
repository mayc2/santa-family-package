import { OrderLedger } from '../storage/index';
import type { OrderRecord } from '../domain/order-types';
import { loadRuntimeConfiguration } from '../runtime-config';
import { createGenerationProviders } from '../providers/index';
import { dispatchFulfillment } from '../fulfillment/dispatch';
import { sha256 } from '../worker-api/http';
import { canonicalJson } from '../domain/order-policy';
import { isTrafficFrozen } from '../runtime-control';
import { tracing } from 'cloudflare:workers';
import { observeOperation } from '../observability/operations';

export type DeliveryCheckStatus = 'healthy' | 'unknown' | 'repair_pending' | 'refund_pending' | 'ineligible' | 'review_required';
export interface DeliveryProbePolicy { cooldownMs: number; healthyIntervalMs: number; leaseMs: number }
interface ProbeOptions {
  now?: () => number;
  policy?: DeliveryProbePolicy;
  dispatch?: typeof dispatchFulfillment;
  requested?: boolean;
}
interface ProbeRow { lease_token: string | null; result: DeliveryCheckStatus | 'checking'; next_check_at: number }

function policyFor(env: AdultApiEnv): DeliveryProbePolicy {
  if (loadRuntimeConfiguration(env).mode === 'synthetic') return {cooldownMs: 60_000, healthyIntervalMs: 86_400_000, leaseMs: 120_000};
  const value = JSON.parse(String(Reflect.get(env, 'DELIVERY_PROBE_POLICY') ?? 'null')) as DeliveryProbePolicy | null;
  if (!value || ![value.cooldownMs, value.healthyIntervalMs, value.leaseMs].every(Number.isSafeInteger)
    || value.cooldownMs < 60_000 || value.healthyIntervalMs < value.cooldownMs || value.healthyIntervalMs > 86_400_000
    || value.leaseMs < 60_000 || value.leaseMs > 300_000) throw new Error('delivery_probe_configuration_required');
  return value;
}

function eligible(order: OrderRecord | null, now: number): order is OrderRecord {
  return Boolean(order && order.paymentState === 'paid' && order.contentState === 'active'
    && order.activeRevisionId && order.initialReadyAt !== null && now < order.initialReadyAt + order.policy.accessWindowMs
    && order.refundState === 'none' && order.stopBillableAt === null && !order.financialReviewRequired
    && order.creditedMinor === 0 && !['open','lost'].includes(order.disputeState));
}

/** Both authenticated help and the scheduler use server-held evidence and the same lease.
 * A user assertion, absent trace, timeout, deletion or normal expiry is never defect proof.
 */
export async function verifyDeliveryDefect(env: AdultApiEnv, orderId: string, options: ProbeOptions = {}): Promise<{status: DeliveryCheckStatus}> {
  return observeOperation({operation:'refund.verify',stage:'manifest',correlationId:await sha256(orderId),tracing},
    ()=>verifyDeliveryEvidence(env,orderId,options));
}

async function verifyDeliveryEvidence(env: AdultApiEnv, orderId: string, options: ProbeOptions): Promise<{status: DeliveryCheckStatus}> {
  const now = options.now ?? Date.now;
  const time = now();
  if (await isTrafficFrozen(env, env.PACKAGE_ASSETS)) return {status:'unknown'};
  const ledger = new OrderLedger(env.ORDER_DB);
  await ledger.ensureDeadlineRefund({orderId, now: time});
  if (await ledger.getRefund(orderId)) return {status:'refund_pending'};
  const order = await ledger.getOrder(orderId);
  if (!eligible(order, time)) return {status:'ineligible'};
  if (order.latestRevisionId !== order.activeRevisionId) {
    const latest = order.latestRevisionId && await ledger.getRevision(order.latestRevisionId);
    if (latest && ['queued','running'].includes(latest.status)) return {status:'repair_pending'};
  }
  const revision = await ledger.getRevision(order.activeRevisionId!);
  if (!revision || revision.status !== 'ready' || revision.deletionGeneration !== order.deletionGeneration) return {status:'ineligible'};
  const policy = options.policy ?? policyFor(env);
  const token = crypto.randomUUID();
  await env.ORDER_DB.prepare(`INSERT INTO delivery_checks(order_id,revision_id,deletion_generation,lease_token,lease_until,next_check_at,result)
    VALUES (?,?,?,?,?,?,'checking') ON CONFLICT(order_id) DO UPDATE SET revision_id=excluded.revision_id,
    deletion_generation=excluded.deletion_generation,lease_token=excluded.lease_token,lease_until=excluded.lease_until,
    next_check_at=excluded.next_check_at,result='checking'
    WHERE (delivery_checks.lease_until IS NULL OR delivery_checks.lease_until<=?)
    AND (delivery_checks.next_check_at<=? OR (?=1 AND delivery_checks.checked_at+?<=?)
      OR delivery_checks.revision_id<>excluded.revision_id OR delivery_checks.deletion_generation<>excluded.deletion_generation)`)
    .bind(orderId, revision.id, order.deletionGeneration, token, time+policy.leaseMs, time+policy.leaseMs, time, time,
      options.requested ? 1 : 0, policy.cooldownMs, time).run();
  const claim = await env.ORDER_DB.prepare('SELECT lease_token,result,next_check_at FROM delivery_checks WHERE order_id=?').bind(orderId).first<ProbeRow>();
  if (claim?.lease_token !== token) return {status: claim?.result && claim.result !== 'checking' ? claim.result : 'unknown'};
  let status: DeliveryCheckStatus = 'unknown';
  let evidence: string | null = null;
  try {
    const records = await ledger.listArtifacts(revision.id);
    const defects: string[] = [];
    const identities = new Set<string>();
    if (records.length !== revision.childCount * 3) defects.push('manifest_count');
    for (const record of records.slice(0,12)) {
      const identity = `${record.childSlot}:${record.kind}`;
      if (identities.has(identity) || record.childSlot < 0 || record.childSlot >= revision.childCount
        || record.deletionGeneration !== order.deletionGeneration || !/^[a-f0-9]{64}$/.test(record.sha256)
        || !record.objectKey.startsWith(`orders/${orderId}/revisions/${revision.id}/children/`)
        || record.byteLength < 1 || record.byteLength > 4*1024*1024) { defects.push('manifest_scope'); continue; }
      identities.add(identity);
      // A successful null read is evidence of absence; a thrown transport error is unknown.
      const object = await env.PACKAGE_ASSETS.get(record.objectKey);
      if (!object) { defects.push(`${identity}:missing`); continue; }
      if (object.size !== record.byteLength || object.httpMetadata?.contentType !== record.mimeType) { defects.push(`${identity}:metadata`); continue; }
      if (await sha256(new Uint8Array(await object.arrayBuffer())) !== record.sha256) defects.push(`${identity}:checksum`);
    }
    const current = await ledger.getOrder(orderId);
    if (!eligible(current, now()) || current.activeRevisionId !== revision.id || current.deletionGeneration !== order.deletionGeneration) return {status: status='ineligible'};
    if (!defects.length) return {status: status='healthy'};
    evidence = await sha256(canonicalJson({revisionId:revision.id,generation:order.deletionGeneration,defects: defects.sort()}));
    const lease = await env.ORDER_DB.prepare('SELECT lease_token FROM delivery_checks WHERE order_id=? AND lease_until>?')
      .bind(orderId,now()).first<{lease_token:string}>();
    if (lease?.lease_token !== token) return {status:status='unknown'};
    let repairCost: number | null = null;
    try {
      const providers = createGenerationProviders(env); // Configuration only; no network request.
      repairCost = (providers.textCostUpperBoundMicros+providers.speechCostUpperBoundMicros)*revision.childCount;
    } catch { /* A proven defect remains proven when safe repair is unconfigured. */ }
    const repairId = `repair-${(await sha256(`${orderId}:${revision.id}`)).slice(0,48)}`;
    const repair = repairCost === null ? null : await ledger.requestVerifiedRepair({orderId,expectedActiveRevisionId:revision.id,
      revisionId:repairId,submissionKey:repairId,evidenceRef:evidence,recipeVersion:revision.recipeVersion,
      estimatedRepairCostMicros:repairCost,now:now()});
    if (repair && repair.status !== 'rejected') {
      try { await (options.dispatch ?? dispatchFulfillment)(env,repair.value); } catch { /* Durable outbox remains due. */ }
      return {status:status='repair_pending'};
    }
    const refund = await ledger.createVerifiedDeliveryRefund({orderId,expectedActiveRevisionId:revision.id,
      expectedDeletionGeneration:order.deletionGeneration,evidenceRef:evidence,now:now()});
    if (refund.status !== 'rejected') return {status:status='refund_pending'};
    const changed = await ledger.getOrder(orderId);
    if (changed?.latestRevisionId !== revision.id) return {status:status='repair_pending'};
    return {status:status='review_required'};
  } catch { return {status:status='unknown'}; }
  finally {
    await env.ORDER_DB.prepare(`UPDATE delivery_checks SET lease_token=NULL,lease_until=NULL,checked_at=?,next_check_at=?,result=?,evidence_hash=?
      WHERE order_id=? AND lease_token=?`).bind(now(),now()+(status==='healthy'?policy.healthyIntervalMs:policy.cooldownMs),status,evidence,orderId,token).run();
  }
}

/** Bounded fair scan; unchanged healthy packages are rechecked on a private interval. */
export async function verifyDueDeliveries(env: AdultApiEnv, limit=5): Promise<void> {
  const now = Date.now();
  const rows = await env.ORDER_DB.prepare(`SELECT o.id FROM orders o LEFT JOIN delivery_checks c ON c.order_id=o.id
    WHERE o.payment_state='paid' AND o.content_state='active' AND o.refund_state='none' AND o.active_revision_id IS NOT NULL
    AND o.financial_review_required=0 AND o.initial_ready_at+json_extract(o.policy_json,'$.accessWindowMs')>?
    AND (c.order_id IS NULL OR c.next_check_at<=? OR c.revision_id<>o.active_revision_id)
    ORDER BY COALESCE(c.next_check_at,o.initial_ready_at),o.id LIMIT ?`).bind(now,now,Math.min(25,Math.max(1,limit))).all<{id:string}>();
  for (const row of rows.results) await verifyDeliveryDefect(env,row.id);
}
