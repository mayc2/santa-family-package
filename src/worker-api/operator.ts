import { verifyOperatorPrincipal, type OperatorAssertionVerifier, type OperatorPolicy } from "../identity/operator";
import { createOperationsService } from "../operations/runtime";
import { loadRuntimeConfiguration } from "../runtime-config";
import { errorResponse, HttpError, jsonResponse, readJsonObject, requireOrigin, sha256 } from "./http";
import { createConfiguredOperatorAccess } from "../identity/operator-oidc";
import type { CostEntryInput } from "../operations/types";

export interface OperatorAccess { verifier?: OperatorAssertionVerifier; policy?: OperatorPolicy }

/** Production authorization requires a separately approved MFA assertion verifier. */
export async function handleOperatorRequest(request: Request, env: AdultApiEnv, access: OperatorAccess = {}): Promise<Response> {
  try {
    const config = loadRuntimeConfiguration(env);
    const assertion = request.headers.get("x-operator-token") ?? "";
    let authorized = false;
    let actor = "local-operator";
    if (config.mode === "synthetic") {
      const expected: unknown = Reflect.get(env, "LOCAL_OPERATOR_TOKEN");
      authorized = typeof expected === "string" && /^[a-f0-9]{64}$/.test(expected) && /^[a-f0-9]{64}$/.test(assertion)
        && await sha256(assertion) === await sha256(expected);
    } else {
      const configured = access.policy && access.verifier ? access : createConfiguredOperatorAccess(env);
      if (configured?.policy && configured.verifier) {
        const principal = await verifyOperatorPrincipal(assertion, configured.verifier, configured.policy, Date.now());
        authorized = Boolean(principal);
        if (principal) actor = principal.subject;
      }
    }
    if (!authorized) throw new HttpError(403, "operator_authentication_required", "Operator authentication is required.");
    const url = new URL(request.url);
    if (url.origin !== config.adultOrigin) throw new HttpError(403, "origin_denied", "Open the operator page directly.");
    const service = createOperationsService(env);
    if (url.pathname === "/api/operator/admission" && ["GET","POST"].includes(request.method)) {
      if (request.method === "POST") {
        requireOrigin(request,config.adultOrigin);
        const body = await readJsonObject(request,512);
        if (Object.keys(body).some(key=>!["paused","expectedUpdatedAt","actionId","evidenceRef"].includes(key))
          || typeof body.paused !== "boolean" || !Number.isSafeInteger(body.expectedUpdatedAt)
          || ![body.actionId,body.evidenceRef].every(value=>typeof value === "string" && /^[A-Za-z0-9][A-Za-z0-9_.:-]{0,127}$/.test(value))) {
          throw new HttpError(400,"invalid_request","Provide a reviewed admission action and current version.");
        }
        const now=Date.now(), actionId=String(body.actionId);
        const actorHash=await sha256(actor), evidenceHash=await sha256(String(body.evidenceRef));
        const previous=await env.ORDER_DB.prepare("SELECT actor_hash,evidence_hash,action FROM operator_audit WHERE id=?").bind(actionId)
          .first<{actor_hash:string;evidence_hash:string;action:string}>();
        const action=body.paused?"sales_pause":"sales_resume";
        if (previous && (previous.actor_hash!==actorHash || previous.evidence_hash!==evidenceHash || previous.action!==action)) throw new HttpError(409,"action_conflict","This action reference has already been used.");
        if (!previous) {
          const results=await env.ORDER_DB.batch([
            env.ORDER_DB.prepare("UPDATE admission_control SET sales_paused=?,updated_at=?,last_operator_action=? WHERE id=1 AND updated_at=?")
              .bind(body.paused?1:0,now,actionId,Number(body.expectedUpdatedAt)),
            env.ORDER_DB.prepare("INSERT INTO operator_audit SELECT ?,?,?,?,? WHERE EXISTS (SELECT 1 FROM admission_control WHERE id=1 AND last_operator_action=?)")
              .bind(actionId,actorHash,action,evidenceHash,now,actionId),
          ]);
          if (results[0]?.meta.changes!==1) throw new HttpError(409,"admission_changed","Reload the current admission state.");
        }
      }
      const state=await env.ORDER_DB.prepare("SELECT sales_paused AS paused,updated_at AS updatedAt,max_open_orders AS maxOpenOrders,max_reserved_cost_micros AS maxReservedCostMicros FROM admission_control WHERE id=1").first();
      return state ? jsonResponse(state) : jsonResponse({error:"admission_not_configured"},503);
    }
    if (url.pathname === "/api/operator/heartbeat" && request.method === "GET") return jsonResponse(await service.heartbeat());
    if (url.pathname === "/api/operator/costs" && request.method === "POST") {
      requireOrigin(request,config.adultOrigin);
      const body=await readJsonObject(request,1_024);
      if (Object.keys(body).some(key=>!["entryId","dayUtc","category","amountMinorUsd","evidenceRef","attestCategoryComplete"].includes(key))
        || ![body.entryId,body.evidenceRef].every(value=>typeof value==="string" && /^[A-Za-z0-9][A-Za-z0-9_.:-]{0,127}$/.test(value))
        || typeof body.dayUtc!=="string" || !/^\d{4}-\d{2}-\d{2}$/.test(body.dayUtc)
        || !["processor_fee","infrastructure","acquisition","other"].includes(String(body.category))
        || !Number.isSafeInteger(body.amountMinorUsd) || Number(body.amountMinorUsd)<0
        || typeof body.attestCategoryComplete!=="boolean") throw new HttpError(400,"invalid_cost_entry","Provide a supported cost record and evidence reference.");
      const parsed=Date.parse(`${body.dayUtc}T00:00:00Z`);
      if (!Number.isFinite(parsed) || new Date(parsed).toISOString().slice(0,10)!==body.dayUtc || parsed>Date.now()) throw new HttpError(400,"invalid_day","Choose a valid UTC date.");
      const result=await service.recordCostEntry({...body,actorHash:await sha256(actor)} as unknown as CostEntryInput);
      return result.status==="rejected" ? jsonResponse({error:result.reason},409) : jsonResponse(result);
    }
    if (url.pathname === "/api/operator/exceptions" && request.method === "GET") {
      const result = await env.ORDER_DB.prepare("SELECT code,occurrences,first_seen_at AS firstSeenAt,last_seen_at AS lastSeenAt FROM operations_alerts ORDER BY last_seen_at DESC LIMIT 100").all();
      const delivery = await env.ORDER_DB.prepare(`SELECT CASE result WHEN 'unknown' THEN 'delivery_verification_unknown' ELSE 'delivery_review_required' END AS code,
        COUNT(*) AS occurrences,MIN(checked_at) AS firstSeenAt,MAX(checked_at) AS lastSeenAt FROM delivery_checks
        WHERE result IN ('unknown','review_required') GROUP BY result`).all();
      return jsonResponse({ exceptions: [...delivery.results, ...result.results] });
    }
    if (url.pathname !== "/api/operator/report" || !["GET", "POST"].includes(request.method)) throw new HttpError(404, "not_found", "This route was not found.");
    const day = url.searchParams.get("day") ?? new Date().toISOString().slice(0, 10);
    const parsedDay = new Date(`${day}T00:00:00Z`);
    if (!/^\d{4}-\d{2}-\d{2}$/.test(day) || !Number.isFinite(parsedDay.getTime()) || parsedDay.toISOString().slice(0, 10) !== day) throw new HttpError(400, "invalid_day", "Choose a valid UTC date.");
    if (request.method === "POST") {
      requireOrigin(request, config.adultOrigin);
      const body = await readJsonObject(request, 128);
      if (Object.keys(body).length) throw new HttpError(400, "invalid_request", "No report options are required.");
      return jsonResponse(await service.buildDailyReport(day));
    }
    const row = await env.ORDER_DB.prepare("SELECT report_json AS report FROM report_snapshots WHERE day_utc = ? ORDER BY version DESC LIMIT 1").bind(day).first<{ report: string }>();
    return row ? jsonResponse(JSON.parse(row.report)) : jsonResponse({ error: "report_not_generated", message: "Generate this day's report first." }, 404);
  } catch (error) { return errorResponse(error); }
}
