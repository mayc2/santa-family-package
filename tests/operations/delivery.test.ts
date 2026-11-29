import { env } from 'cloudflare:workers';
import { applyD1Migrations } from 'cloudflare:test';
import { beforeAll, expect, inject, it, vi } from 'vitest';
import { OrderLedger } from '../../src/storage/index';
import { SYNTHETIC_OFFER } from '../../src/worker-api/services';
import { sha256 } from '../../src/worker-api/http';
import { verifyDeliveryDefect } from '../../src/operations/delivery';
import type { MutationResult } from '../../src/domain/order-types';

const ledger = new OrderLedger(env.ORDER_DB);
const probePolicy = {cooldownMs:60_000,healthyIntervalMs:86_400_000,leaseMs:120_000};
function accepted<T>(value:MutationResult<T>):T { if(value.status==='rejected') throw new Error(value.reason); return value.value; }
beforeAll(async()=>{await applyD1Migrations(env.ORDER_DB,inject('migrations'));});

async function ready(costCap=100_000) {
  const id=crypto.randomUUID(), time=Date.now()-1_000;
  const policy={...SYNTHETIC_OFFER,maxProductionCostMicros:costCap};
  await ledger.configureAdmission({maxOpenOrders:100,maxReservedCostMicros:100_000_000,salesPaused:false},time);
  accepted(await ledger.reserveCheckout({orderId:id,buyerRef:crypto.randomUUID(),attemptKey:id,returnNonceHash:'a'.repeat(64),policy,now:time}));
  accepted(await ledger.attachCheckoutSession({attemptKey:id,sessionRef:`session-${id}`,now:time}));
  accepted(await ledger.recordVerifiedPayment({provider:'fixture',eventId:id,eventHash:'b'.repeat(64),attemptKey:id,sessionRef:`session-${id}`,
    paymentRef:`payment-${id}`,amountMinor:policy.amountMinor,currency:'USD',paidAt:time,observedAt:time}));
  accepted(await ledger.saveDraft({orderId:id,expectedVersion:0,authorityRef:'synthetic-authority',payload:{children:[{displayName:'Synthetic Snow'}]},now:time}));
  const revision=accepted(await ledger.submitRevision({orderId:id,revisionId:crypto.randomUUID(),submissionKey:crypto.randomUUID(),expectedDraftVersion:1,purpose:'initial',recipeVersion:'fixture-v1',now:time}));
  // These tests isolate post-publication integrity. Real format/content validation
  // and native generation are covered by rendering and Workflow integration tests.
  for(const kind of ['letter_pdf','certificate_pdf','audio_mp3'] as const) {
    const bytes=new TextEncoder().encode(`verified-fixture:${kind}`);
    const objectKey=`orders/${id}/revisions/${revision.id}/children/1/${kind}`;
    const mimeType=kind==='audio_mp3'?'audio/mpeg':'application/pdf';
    await env.PACKAGE_ASSETS.put(objectKey,bytes,{httpMetadata:{contentType:mimeType}});
    accepted(await ledger.recordArtifact({revisionId:revision.id,childSlot:0,kind,objectKey,sha256:await sha256(bytes),byteLength:bytes.length,mimeType,verifiedAt:time,deletionGeneration:0,now:time}));
  }
  accepted(await ledger.publishRevision({revisionId:revision.id,manifestHash:'c'.repeat(64),accessVerifiedAt:time,now:time}));
  return {id,revision,time};
}

it('checks healthy bytes once per cooldown and allows an authenticated later recheck',async()=>{
  const {id,revision}=await ready(); let now=Date.now();
  const options={now:()=>now,policy:probePolicy,requested:true,dispatch:vi.fn()};
  expect(await verifyDeliveryDefect(env,id,options)).toEqual({status:'healthy'});
  const artifact=(await ledger.listArtifacts(revision.id))[0]!;
  await env.PACKAGE_ASSETS.delete(artifact.objectKey);
  expect(await verifyDeliveryDefect(env,id,options)).toEqual({status:'healthy'});
  now+=60_001;
  expect(await verifyDeliveryDefect(env,id,options)).toEqual({status:'repair_pending'});
  expect(options.dispatch).toHaveBeenCalledTimes(1);
  const order=(await ledger.getOrder(id))!;
  const repair=(await ledger.getRevision(order.latestRevisionId!))!;
  expect(repair.purpose).toBe('repair');
  expect(repair.sourceRevisionId).toBe(revision.id);
  expect(order.activeRevisionId).toBe(revision.id);
  expect(order.correctionsUsed).toBe(0);
  expect((await ledger.getDraft(id))?.version).toBe(1);
});

it('concurrent proactive and requested checks create one repair from immutable content',async()=>{
  const {id,revision}=await ready();
  await env.PACKAGE_ASSETS.delete((await ledger.listArtifacts(revision.id))[1]!.objectKey);
  const dispatch=vi.fn();
  const results=await Promise.all(Array.from({length:6},()=>verifyDeliveryDefect(env,id,{policy:probePolicy,dispatch,requested:true})));
  expect(results.some(result=>result.status==='repair_pending')).toBe(true);
  expect(dispatch).toHaveBeenCalledTimes(1);
  expect((await env.ORDER_DB.prepare("SELECT COUNT(*) AS count FROM revisions WHERE order_id=? AND purpose='repair'").bind(id).first<{count:number}>())?.count).toBe(1);
  expect(await ledger.getRefund(id)).toBeNull();
});

it('a confirmed unrecoverable defect creates one refund without buying unaffordable generation',async()=>{
  const {id,revision}=await ready(1);
  await env.PACKAGE_ASSETS.delete((await ledger.listArtifacts(revision.id))[2]!.objectKey);
  const dispatch=vi.fn();
  expect(await verifyDeliveryDefect(env,id,{policy:probePolicy,dispatch})).toEqual({status:'refund_pending'});
  expect(await verifyDeliveryDefect(env,id,{policy:probePolicy,dispatch})).toEqual({status:'refund_pending'});
  expect(dispatch).not.toHaveBeenCalled();
  expect((await ledger.getRefund(id))?.reason).toBe('terminal_failure');
  expect((await ledger.getRefund(id))?.amountMinor).toBe(999);
});

it('normal expiry and requested erasure cannot be treated as failed delivery',async()=>{
  const expired=await ready();
  expect(await verifyDeliveryDefect(env,expired.id,{policy:probePolicy,now:()=>expired.time+SYNTHETIC_OFFER.accessWindowMs+1})).toEqual({status:'ineligible'});
  expect(await ledger.getRefund(expired.id)).toBeNull();
  const deleted=await ready();
  accepted(await ledger.beginDeletion({orderId:deleted.id,deletionId:crypto.randomUUID(),scope:'content',externalManifestRef:'synthetic-tombstone',now:Date.now()}));
  expect(await verifyDeliveryDefect(env,deleted.id,{policy:probePolicy})).toEqual({status:'ineligible'});
  expect(await ledger.getRefund(deleted.id)).toBeNull();
});

it('storage transport uncertainty never becomes an automatic repair or refund',async()=>{
  const {id}=await ready();
  const unavailable={...env,PACKAGE_ASSETS:{head:env.PACKAGE_ASSETS.head.bind(env.PACKAGE_ASSETS),get:async()=>{throw new Error('synthetic transport outage');}} as unknown as R2Bucket};
  expect(await verifyDeliveryDefect(unavailable,id,{policy:probePolicy})).toEqual({status:'unknown'});
  expect(await ledger.getRefund(id)).toBeNull();
});
