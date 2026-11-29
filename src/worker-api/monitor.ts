import { jsonResponse, sha256 } from './http';

/** Independent monitor credential can read only a maintenance timestamp. */
export async function handleMonitorRequest(request: Request, env: AdultApiEnv): Promise<Response> {
  const configured: unknown = Reflect.get(env,'MONITOR_TOKEN');
  const supplied = request.headers.get('Authorization')?.match(/^Bearer ([a-f0-9]{64})$/)?.[1];
  if (request.method !== 'GET' || typeof configured !== 'string' || !/^[a-f0-9]{64}$/.test(configured)
    || !supplied || await sha256(configured) !== await sha256(supplied)) return jsonResponse({error:'monitor_authentication_required'},403);
  const row = await env.ORDER_DB.prepare('SELECT last_completed_at AS lastCompletedAt FROM maintenance_monitor WHERE id=1')
    .first<{lastCompletedAt:number|null}>();
  if (!row || row.lastCompletedAt === null) return jsonResponse({error:'heartbeat_unavailable'},503);
  return jsonResponse({status:'ok',lastCompletedAt:row.lastCompletedAt,outcome:'complete'});
}
