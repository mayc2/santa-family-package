import { env, exports } from 'cloudflare:workers';
import { applyD1Migrations } from 'cloudflare:test';
import { afterEach,beforeAll,expect,inject,it } from 'vitest';
import { handleOperatorRequest } from '../../src/worker-api/operator';
import { handleMonitorRequest } from '../../src/worker-api/monitor';
import { createOperationsService,runScheduledOperations } from '../../src/operations/runtime';
import { OrderLedger } from '../../src/storage/index';
import { SYNTHETIC_OFFER } from '../../src/worker-api/services';
import { FREEZE_OBJECT } from '../../src/runtime-control';
import type { MutationResult } from '../../src/domain/order-types';

beforeAll(async()=>{await applyD1Migrations(env.ORDER_DB,inject('migrations'));});
afterEach(async()=>{await env.PACKAGE_ASSETS.delete(FREEZE_OBJECT);});
const token='3a'.repeat(32);
function accepted<T>(value:MutationResult<T>):T {if(value.status==='rejected') throw new Error(value.reason);return value.value;}
function operator(path:string,body?:unknown,extra:Record<string,string>={}) {
  return new Request(`${env.ADULT_ORIGIN}/api/operator/${path}`,{method:body?'POST':'GET',headers:{'x-operator-token':token,Origin:env.ADULT_ORIGIN,'Content-Type':'application/json',...extra},...(body?{body:JSON.stringify(body)}:{})});
}

it('denies operator access by default and records versioned sales controls without altering quotas',async()=>{
  const ledger=new OrderLedger(env.ORDER_DB);
  const time=Date.now()-10;
  await ledger.configureAdmission({maxOpenOrders:10,maxReservedCostMicros:100_000,salesPaused:false},time);
  expect((await handleOperatorRequest(operator('admission'),env)).status).toBe(403);
  const local={...env,LOCAL_OPERATOR_TOKEN:token};
  const body={paused:true,expectedUpdatedAt:time,actionId:crypto.randomUUID(),evidenceRef:'synthetic-maintenance'};
  const response=await handleOperatorRequest(operator('admission',body),local);
  expect(response.status).toBe(200);
  expect(await response.json()).toMatchObject({paused:1,maxOpenOrders:10,maxReservedCostMicros:100_000});
  expect((await handleOperatorRequest(operator('admission',body),local)).status).toBe(200);
  expect((await handleOperatorRequest(operator('admission',{...body,actionId:crypto.randomUUID(),paused:false}),local)).status).toBe(409);
  expect((await handleOperatorRequest(operator('admission',body,{Origin:'https://unrelated.invalid'}),local)).status).toBe(403);
  expect((await env.ORDER_DB.prepare('SELECT COUNT(*) AS n FROM operator_audit WHERE id=?').bind(body.actionId).first<{n:number}>())?.n).toBe(1);
});

it('keeps monitor authority separate, redacted, and readable during a traffic freeze',async()=>{
  const local={...env,MONITOR_TOKEN:token};
  const request=new Request(`${env.ADULT_ORIGIN}/api/monitor/heartbeat`,{headers:{Authorization:`Bearer ${token}`}});
  expect((await handleMonitorRequest(request,env)).status).toBe(403);
  expect((await handleMonitorRequest(request,local)).status).toBe(503);
  await env.ORDER_DB.prepare('INSERT INTO maintenance_monitor VALUES (1,?)').bind(Date.now()).run();
  const response=await handleMonitorRequest(request,local);
  expect(response.status).toBe(200);
  expect(Object.keys(await response.json() as object).sort()).toEqual(['lastCompletedAt','outcome','status']);
  expect((await handleOperatorRequest(operator('report'),local)).status).toBe(403);
  await env.PACKAGE_ASSETS.put(FREEZE_OBJECT,'{"reason":"synthetic-restore"}');
  expect((await exports.default.fetch(`${env.ADULT_ORIGIN}/health`)).status).toBe(503);
  expect((await handleMonitorRequest(request,local)).status).toBe(200);
  const before=await env.ORDER_DB.prepare('SELECT last_completed_at FROM maintenance_monitor WHERE id=1').first();
  await runScheduledOperations(local,Date.now());
  expect(await env.ORDER_DB.prepare('SELECT last_completed_at FROM maintenance_monitor WHERE id=1').first()).toEqual(before);
});

it('reconciles one synthetic refund from an external payment receipt and survives replay',async()=>{
  const ledger=new OrderLedger(env.ORDER_DB),now=Date.now()-1_000,id=crypto.randomUUID();
  await ledger.configureAdmission({maxOpenOrders:10,maxReservedCostMicros:1_000_000,salesPaused:false},now);
  accepted(await ledger.reserveCheckout({orderId:id,buyerRef:crypto.randomUUID(),attemptKey:id,returnNonceHash:'a'.repeat(64),policy:SYNTHETIC_OFFER,now}));
  accepted(await ledger.attachCheckoutSession({attemptKey:id,sessionRef:`cs-${id}`,now}));
  accepted(await ledger.recordVerifiedPayment({provider:'fixture',eventId:id,eventHash:'b'.repeat(64),attemptKey:id,sessionRef:`cs-${id}`,paymentRef:`pi-${id}`,amountMinor:999,currency:'USD',paidAt:now,observedAt:now}));
  await env.PACKAGE_ASSETS.put(`provider-fixtures/payments/${id}.json`,JSON.stringify({version:1,orderId:id,attemptKey:id,sessionRef:`cs-${id}`,paymentRef:`pi-${id}`,amountMinor:999,currency:'USD',paidAt:now,eventId:id,eventHash:'b'.repeat(64)}));
  accepted(await ledger.createVerifiedRefund({orderId:id,reason:'setup_access_failure',evidenceRef:'synthetic-verified-failure',now}));
  const service=createOperationsService(env);
  expect((await service.runPass({owner:crypto.randomUUID()})).status).toBe('complete');
  expect((await ledger.getRefund(id))?.state).toBe('succeeded');
  const receipt=await (await env.PACKAGE_ASSETS.get(`provider-fixtures/refunds/${id}.json`))!.text();
  await service.runPass({owner:crypto.randomUUID()});
  expect(await (await env.PACKAGE_ASSETS.get(`provider-fixtures/refunds/${id}.json`))!.text()).toBe(receipt);
  expect((await ledger.getOrder(id))?.creditedMinor).toBe(999);
});

it('requires explicit cost evidence and distinguishes a recorded zero from missing costs',async()=>{
  const local={...env,LOCAL_OPERATOR_TOKEN:token};
  const body={entryId:crypto.randomUUID(),dayUtc:new Date().toISOString().slice(0,10),category:'acquisition',amountMinorUsd:0,evidenceRef:'synthetic-zero-invoice',attestCategoryComplete:true};
  expect((await handleOperatorRequest(operator('costs',body),local)).status).toBe(200);
  const report=await createOperationsService(local).buildDailyReport(body.dayUtc);
  expect(report.recordedCosts.find(row=>row.category==='acquisition')).toMatchObject({state:'reconciled',amountMinorUsd:0});
  expect(report.recordedCosts.find(row=>row.category==='infrastructure')).toMatchObject({state:'absent',amountMinorUsd:null});
  expect(report.contribution.status).toBe('unavailable');
  expect((await handleOperatorRequest(operator('report?day=9999-99-99'),local)).status).toBe(400);
});
