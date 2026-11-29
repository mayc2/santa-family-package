import { canonicalJson, digest, requireSafeInteger } from "../domain/order-policy";
import type { DailyReport, OperationsOptions } from "./types";
import { recordedCostStatement,utcDayStart } from "./costs";

/** UTC cash flows and current liabilities. No child inputs, contact data, or bearer material. */
export async function buildDailyReport(options: OperationsOptions, dayUtc: string): Promise<DailyReport> {
  const start=utcDayStart(dayUtc);
  const end = start + 86_400_000; const now = options.clock();
  requireSafeInteger(now, "report timestamp");
  if (start > now) throw new Error("Report day is in the future");
  const results = await options.db.batch([
    options.db.prepare(`SELECT COUNT(*) AS count, SUM(amount_minor) AS collectedMinor, currency FROM orders
      WHERE paid_at >= ? AND paid_at < ? GROUP BY currency ORDER BY currency`).bind(start, end),
    options.db.prepare(`SELECT state, COUNT(*) AS count, SUM(amount_minor) AS amountMinor, currency FROM refund_obligations GROUP BY state,currency ORDER BY currency,state`),
    options.db.prepare(`SELECT
      (SELECT COUNT(*) FROM revisions WHERE submitted_at >= ? AND submitted_at < ?) AS submitted,
      (SELECT COUNT(*) FROM revisions WHERE ready_at >= ? AND ready_at < ?) AS ready,
      (SELECT COUNT(*) FROM revisions WHERE ready_at >= ? AND ready_at < ? AND ready_at > deadline_at) AS late,
      (SELECT AVG(ready_at - submitted_at) FROM revisions WHERE ready_at >= ? AND ready_at < ?) AS meanReadyMs,
      (SELECT MAX(ready_at - submitted_at) FROM revisions WHERE ready_at >= ? AND ready_at < ?) AS maxReadyMs`).bind(start, end, start, end, start, end, start, end, start, end),
    options.db.prepare(`SELECT o.currency,
      SUM(CASE WHEN o.payment_ref IS NOT NULL AND o.latest_revision_id IS NULL AND o.refund_state <> 'succeeded' AND o.credited_minor<o.amount_minor THEN 1 ELSE 0 END) AS unfinishedPaid,
      SUM(CASE WHEN o.fulfillment_state IN ('queued','running') AND o.refund_state = 'none' THEN 1 ELSE 0 END) AS activeProduction,
      COALESCE((SELECT SUM(c.reserved_cost_micros) FROM checkout_reservations c JOIN orders x ON x.id = c.order_id WHERE c.capacity_released_at IS NULL AND x.currency = o.currency),0) AS reservedCostMicros,
      COALESCE((SELECT SUM(MIN(f.amount_minor,x.amount_minor-x.credited_minor)) FROM refund_obligations f JOIN orders x ON x.id=f.order_id WHERE f.state <> 'succeeded' AND f.currency = o.currency),0) AS pendingRefundMinor
      FROM orders o GROUP BY o.currency ORDER BY o.currency`),
    options.db.prepare(`SELECT COALESCE(SUM(actual_cost_micros),0) AS knownCostMicros,
      COALESCE(SUM(CASE WHEN actual_cost_micros IS NULL THEN estimated_cost_micros ELSE 0 END),0) AS unpricedUpperBoundMicros,
      COALESCE(SUM(CASE WHEN actual_cost_micros IS NULL THEN 1 ELSE 0 END),0) AS unpricedAttempts,
      COALESCE(SUM(CASE WHEN status IN ('in_flight','unknown') THEN 1 ELSE 0 END),0) AS unresolvedAttempts,
      COALESCE(SUM(CASE WHEN status = 'failed' THEN 1 ELSE 0 END),0) AS failedAttempts
      FROM provider_attempts WHERE started_at >= ? AND started_at < ?`).bind(start, end),
    options.db.prepare(`SELECT
      (SELECT COUNT(*) FROM outbox_actions WHERE state IN ('pending','failed','leased')) AS pendingActions,
      (SELECT COUNT(*) FROM outbox_actions WHERE state = 'unknown') AS unknownActions,
      (SELECT COUNT(*) FROM deletion_intents WHERE state = 'pending') AS activeDeletions,
      (SELECT COUNT(*) FROM delivery_checks WHERE result='unknown') AS deliveryChecksUnknown,
      (SELECT COUNT(*) FROM delivery_checks WHERE result='review_required') AS deliveryChecksReviewRequired,
      (SELECT completed_at FROM operations_heartbeat WHERE id = 1) AS heartbeatCompletedAt,
      (SELECT ? - MIN(submitted_at) FROM revisions r JOIN orders o ON o.id=r.order_id WHERE r.status IN ('queued','running') AND o.refund_state='none') AS oldestProductionAgeMs`).bind(now),
    options.db.prepare("SELECT COALESCE(MAX(rowid),0) AS watermark FROM ledger_events"),
    options.db.prepare("SELECT COUNT(*) AS count, SUM(amount_minor) AS amountMinor, currency FROM refund_obligations WHERE state='succeeded' AND succeeded_at >= ? AND succeeded_at < ? GROUP BY currency ORDER BY currency").bind(start, end),
    options.db.prepare("SELECT dispute_state AS state, COUNT(*) AS count, SUM(amount_minor) AS amountMinor, currency FROM orders WHERE dispute_state <> 'none' GROUP BY dispute_state,currency ORDER BY currency,dispute_state"),
    options.db.prepare("SELECT purpose,state,COUNT(*) AS count FROM notification_deliveries GROUP BY purpose,state ORDER BY purpose,state"),
    options.db.prepare(`SELECT sales_paused AS salesPaused,max_open_orders AS maxOpenOrders,max_reserved_cost_micros AS maxReservedCostMicros,
      (SELECT COUNT(*) FROM checkout_reservations WHERE capacity_released_at IS NULL) AS openReservations,
      (SELECT COALESCE(SUM(reserved_cost_micros),0) FROM checkout_reservations WHERE capacity_released_at IS NULL) AS reservedCostMicros FROM admission_control WHERE id=1`),
    options.db.prepare("SELECT code,occurrences FROM operations_alerts ORDER BY code"),
    options.db.prepare(`SELECT CASE WHEN credited_minor=amount_minor THEN 'full' ELSE 'partial' END AS state,
      COUNT(*) AS count,SUM(credited_minor) AS creditedMinor,currency,SUM(financial_review_required) AS financialReviewCount
      FROM orders WHERE credited_minor>0 GROUP BY state,currency ORDER BY currency,state`),
    recordedCostStatement(options.db,dayUtc),
  ]);
  const recordedCosts=results[13]!.results as DailyReport['recordedCosts'];
  const payments=results[0]!.results as DailyReport['payments']; const completedRefunds=results[7]!.results as DailyReport['completedRefunds'];
  const costs=results[4]!.results[0] as DailyReport['costs']; const credits=results[12]!.results as DailyReport['credits'];
  const disputes=results[8]!.results as DailyReport['disputes']; const refunds=results[1]!.results as DailyReport['refunds'];
  const reasons:string[]=[];
  if (recordedCosts.some(value=>value.state!=='reconciled')) reasons.push('cost_categories_unreconciled');
  if (costs.unpricedAttempts>0 || costs.unresolvedAttempts>0) reasons.push('provider_cost_unknown');
  if (payments.some(value=>value.currency!=='USD') || completedRefunds.some(value=>value.currency!=='USD')) reasons.push('foreign_currency_flows');
  if (credits.some(value=>value.financialReviewCount>0) || disputes.some(value=>value.state==='open' || value.state==='lost') || refunds.some(value=>value.state!=='succeeded')) reasons.push('financial_reconciliation_outstanding');
  const cash=payments.reduce((sum,value)=>sum+value.collectedMinor,0);
  const refunded=completedRefunds.reduce((sum,value)=>sum+value.amountMinor,0);
  const recorded=recordedCosts.reduce((sum,value)=>sum+(value.amountMinorUsd ?? 0),0);
  let contribution:number|null=null;
  if ([cash,refunded,recorded,costs.knownCostMicros].every(Number.isSafeInteger)) {
    const exact=(BigInt(cash)-BigInt(refunded)-BigInt(recorded))*10_000n-BigInt(costs.knownCostMicros);
    if (exact>=BigInt(Number.MIN_SAFE_INTEGER) && exact<=BigInt(Number.MAX_SAFE_INTEGER)) contribution=Number(exact);
  }
  if (contribution===null) reasons.push('arithmetic_range_exceeded');
  const report: DailyReport = {
    calculationVersion: 1, dayUtc, generatedAt: now, watermark: Number((results[6]?.results[0] as {watermark?: number} | undefined)?.watermark ?? 0),
    payments: (results[0]?.results ?? []) as DailyReport["payments"],
    refunds: (results[1]?.results ?? []) as DailyReport["refunds"],
    funnel: results[2]!.results[0] as DailyReport["funnel"],
    obligations: (results[3]?.results ?? []) as DailyReport["obligations"],
    costs: results[4]!.results[0] as DailyReport["costs"],
    health: results[5]!.results[0] as DailyReport["health"],
    completedRefunds: results[7]!.results as DailyReport["completedRefunds"],
    disputes: results[8]!.results as DailyReport["disputes"],
    notifications: results[9]!.results as DailyReport["notifications"],
    capacity: (results[10]!.results[0] as DailyReport["capacity"] | undefined) ?? null,
    alerts: results[11]!.results as DailyReport["alerts"],
    credits:results[12]!.results as DailyReport['credits'],
    recordedCosts, contribution:{status:reasons.length?'unavailable':'available',cashContributionUsdMicros:reasons.length?null:contribution,reasons},
    limitations: [
      "Payments, completed refunds, submissions, readiness and provider usage are UTC-day flows; refund states, notifications, disputes and obligations are current snapshots.",
      "Provider cost units are USD micros. Unknown actual usage retains its upper-bound reservation.",
      "Credited balances include externally initiated credits and are current cumulative snapshots; do not add them to the completed-refund day flow.",
      "Recorded cost categories require explicit operator completeness attestations; an absent category is not zero spending.",
      "Cash contribution uses evidenced USD collections, completed refunds, provider usage and reconciled recorded expenses. It is not earned revenue or profit; future fulfillment, tax and labor still need separate accounting.",
      "Paid unfinished purchases remain funded obligations. No visitor denominator or campaign attribution is inferred.",
    ],
  };
  const contentHash = await digest(canonicalJson({...report, generatedAt: 0,
    health: {...report.health, heartbeatCompletedAt: null, oldestProductionAgeMs: null}}));
  // Content identity deduplicates concurrent retries; changed facts append a version.
  await options.db.prepare(`INSERT OR IGNORE INTO report_snapshots(day_utc,version,calculation_version,content_hash,watermark,report_json,generated_at)
    SELECT ?, COALESCE(MAX(version),0) + 1, ?, ?, ?, ?, ? FROM report_snapshots WHERE day_utc = ?`)
    .bind(dayUtc, report.calculationVersion, contentHash, report.watermark, canonicalJson(report), now, dayUtc).run();
  const saved = await options.db.prepare("SELECT report_json AS body FROM report_snapshots WHERE day_utc=? AND calculation_version=? AND content_hash=?")
    .bind(dayUtc, report.calculationVersion, contentHash).first<{body: string}>();
  if (!saved) throw new Error("report_snapshot_unavailable");
  return JSON.parse(saved.body) as DailyReport;
}
