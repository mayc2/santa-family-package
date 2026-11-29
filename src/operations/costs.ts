import { canonicalJson,digest,requireDigest,requireReference,requireSafeInteger } from "../domain/order-policy";
import type { CostEntryInput,CostEntryResult,OperationsOptions,RecordedCostCategory } from "./types";

export function utcDayStart(dayUtc:string):number {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(dayUtc)) throw new Error('Invalid UTC day');
  const start=Date.parse(`${dayUtc}T00:00:00.000Z`);
  if (!Number.isFinite(start) || new Date(start).toISOString().slice(0,10)!==dayUtc) throw new Error('Invalid UTC day');
  return start;
}

/** Explicit operator evidence only. API authorization and manual attestation precede this server command. */
export async function recordCostEntry(options:OperationsOptions,input:CostEntryInput):Promise<CostEntryResult> {
  requireReference(input.entryId,'cost entry'); requireReference(input.evidenceRef,'cost evidence'); requireDigest(input.actorHash);
  requireSafeInteger(input.amountMinorUsd,'cost amount');
  if (!['processor_fee','infrastructure','acquisition','other'].includes(input.category) || typeof input.attestCategoryComplete!=='boolean') throw new Error('Invalid cost category/attestation');
  const now=options.clock(); requireSafeInteger(now,'cost timestamp');
  if (utcDayStart(input.dayUtc)>now) throw new Error('Cost day is in the future');
  const auditId=crypto.randomUUID(); const evidenceHash=await digest(canonicalJson(input));
  const matches=`EXISTS (SELECT 1 FROM cost_journal WHERE entry_id=? AND day_utc=? AND category=? AND amount_minor_usd=? AND evidence_ref=? AND actor_hash=?)`;
  const proof=[input.entryId,input.dayUtc,input.category,input.amountMinorUsd,input.evidenceRef,input.actorHash] as const;
  const writes=await options.db.batch([
    options.db.prepare('INSERT OR IGNORE INTO cost_journal VALUES (?,?,?,?,?,?,?)').bind(...proof,now),
    options.db.prepare(`INSERT INTO cost_category_attestations
      SELECT ?,?,?,COUNT(*),SUM(amount_minor_usd),MAX(rowid),?,?,? FROM cost_journal WHERE day_utc=? AND category=?
      HAVING ?>0 AND ${matches}`).bind(auditId,input.dayUtc,input.category,input.evidenceRef,input.actorHash,now,input.dayUtc,input.category,Number(input.attestCategoryComplete),...proof),
    options.db.prepare(`INSERT INTO operator_audit(id,actor_hash,action,evidence_hash,created_at)
      SELECT ?,?,'cost_entry',?,? WHERE ${matches}`).bind(`cost:${auditId}`,input.actorHash,evidenceHash,now,...proof),
  ]);
  const entry=await options.db.prepare(`SELECT 1 AS matched FROM cost_journal WHERE entry_id=? AND day_utc=? AND category=? AND amount_minor_usd=? AND evidence_ref=? AND actor_hash=?`)
    .bind(...proof).first<{matched:number}>();
  if (!entry) return {status:'rejected',reason:'cost_entry_conflict'};
  const category=(await readRecordedCosts(options.db,input.dayUtc)).find(value=>value.category===input.category)!;
  return {status:(writes[0]?.meta.changes ?? 0)>0?'applied':'duplicate',entryId:input.entryId,categoryState:category.state==='reconciled'?'reconciled':'unreconciled'};
}

export function recordedCostStatement(db:D1Database,dayUtc:string):D1PreparedStatement {
  utcDayStart(dayUtc);
  return db.prepare(`WITH categories(category) AS (VALUES ('processor_fee'),('infrastructure'),('acquisition'),('other')),
    totals AS (SELECT category,COUNT(*) AS entries,SUM(amount_minor_usd) AS total,MAX(rowid) AS watermark FROM cost_journal WHERE day_utc=? GROUP BY category),
    attestations AS (SELECT * FROM cost_category_attestations WHERE rowid IN
      (SELECT MAX(rowid) FROM cost_category_attestations WHERE day_utc=? GROUP BY category))
    SELECT c.category,'USD' AS currency,COALESCE(t.entries,0) AS entryCount,t.total AS amountMinorUsd,
      CASE WHEN a.entry_count=t.entries AND a.total_minor_usd=t.total AND a.last_entry_rowid=t.watermark THEN 'reconciled'
        WHEN t.entries IS NULL THEN 'absent' ELSE 'unreconciled' END AS state
    FROM categories c LEFT JOIN totals t ON t.category=c.category LEFT JOIN attestations a ON a.category=c.category ORDER BY c.category`)
    .bind(dayUtc,dayUtc);
}
export async function readRecordedCosts(db:D1Database,dayUtc:string):Promise<RecordedCostCategory[]> {
  const results=await recordedCostStatement(db,dayUtc).all<RecordedCostCategory>();
  return results.results;
}
