const test=require('node:test'),assert=require('node:assert/strict');
const {openStore}=require('../src/store'),{ingestEvent}=require('../src/ingest'),{recoverySnapshot}=require('../src/supplier-recovery');
const event={id:'return-v1',type:'supplier.recovery.snapshot',tenantId:'buyer-a',source:'mypos',sourceRecordId:'consumable-return:1',sourceVersion:1,occurredAt:'2026-12-05T12:00:00.000Z',locationId:'1',actorId:'2',payload:{currency:'USD',supplierId:'1',dispatchedCarryingCents:267,creditedCarryingCents:0,merchandiseCreditCents:0,recoverableTaxCreditCents:0,expenseTaxCreditCents:0,appliedCents:0,refundedCents:0}};
test('recovery separates dispatch, posted merchandise, tax and settlement; no spend or savings facts',()=>{
 const db=openStore(':memory:');try{
 assert.equal(ingestEvent(db,event).status,'accepted');
 assert.equal(recoverySnapshot(db,'buyer-a').currencies[0].uncreditedCarryingCents,267);
 const posted={...event,id:'return-v2',sourceVersion:2,payload:{...event.payload,creditedCarryingCents:267,merchandiseCreditCents:300,recoverableTaxCreditCents:45}};
 assert.equal(ingestEvent(db,posted).status,'accepted');
 const settled={...posted,id:'return-v3',sourceVersion:3,payload:{...posted.payload,appliedCents:100,refundedCents:245}};
 assert.equal(ingestEvent(db,settled).status,'accepted');
 assert.equal(ingestEvent(db,settled).status,'duplicate');assert.equal(ingestEvent(db,posted).status,'stale');
 const row=recoverySnapshot(db,'buyer-a').currencies[0];
 assert.equal(row.postedCreditCents,345);assert.equal(row.unsettledCreditCents,0);assert.equal(row.merchandiseVarianceCents,33);assert.equal(row.refundedCents,245);
 assert.equal(db.prepare('SELECT COUNT(*) n FROM spend_facts').get().n,0);
 assert.equal(db.prepare('SELECT COUNT(*) n FROM allocation_facts').get().n,0);
 assert.equal(db.prepare('SELECT COUNT(*) n FROM savings_opportunities').get().n,0);
 assert.equal(recoverySnapshot(db,'buyer-b').returns.length,0);
 }finally{db.close();}
});
test('reject invalid cents and over-settlement without storing evidence',()=>{
 const db=openStore(':memory:');try{
 for(const p of [{refundedCents:1},{creditedCarryingCents:268},{merchandiseCreditCents:-1},{merchandiseCreditCents:0.1},{recoverableTaxCreditCents:Number.MAX_SAFE_INTEGER,merchandiseCreditCents:1},{currency:'$'},{extra:1}]){
  assert.throws(()=>ingestEvent(db,{...event,payload:{...event.payload,...p}}),/Invalid supplier recovery/);
 }
 assert.equal(db.prepare('SELECT COUNT(*) n FROM spend_events').get().n,0);
 }finally{db.close();}
});
test('currencies remain separate and only latest version contributes',()=>{
 const db=openStore(':memory:');try{
 ingestEvent(db,event);ingestEvent(db,{...event,id:'other-return',sourceRecordId:'consumable-return:2',payload:{...event.payload,currency:'JMD'}});
 assert.equal(recoverySnapshot(db,'buyer-a').currencies.length,2);
 }finally{db.close();}
});
