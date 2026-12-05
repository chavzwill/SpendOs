const {test}=require('node:test'),assert=require('node:assert/strict');
const {openStore}=require('../src/store'),{ingestEvent}=require('../src/ingest'),{billSnapshot}=require('../src/operating-bills');
const e={id:'bill-1-v1',type:'expense.bill.snapshot',tenantId:'a',source:'mypos',sourceRecordId:'operating-bill:1',sourceVersion:1,occurredAt:'2026-12-05T12:00:00.000Z',actorId:'1',locationId:'1',payload:{currency:'JMD',categoryCode:'5600',vendorId:'1',status:'approved',billDate:'2026-12-01',dueDate:'2026-12-20',expenseCents:10000,taxCents:1500,paidCents:0}};
test('bill recognition and settlement are separate, latest snapshot only, no purchase or savings duplication',()=>{const db=openStore(':memory:');try{
 ingestEvent(db,e);const next={...e,id:'bill-1-v2',sourceVersion:2,payload:{...e.payload,paidCents:5000,status:'part_paid'}};
 ingestEvent(db,next);assert.equal(ingestEvent(db,next).status,'duplicate');
 const final={...next,id:'bill-1-v3',sourceVersion:3,payload:{...next.payload,paidCents:11500,status:'paid'}};ingestEvent(db,final);
 assert.deepEqual(billSnapshot(db,'a').currencies,[{currency:'JMD',billCount:1,expenseCents:10000,taxCents:1500,paidCents:11500,outstandingCents:0}]);
 assert.equal(billSnapshot(db,'b').bills.length,0);assert.equal(db.prepare('SELECT COUNT(*) n FROM spend_facts').get().n,0);
 }finally{db.close();}});
test('reject overpayment, inconsistent state, invalid dates, fractional cents',()=>{const db=openStore(':memory:');try{for(const p of [{paidCents:11501},{status:'paid'},{dueDate:'2026-02-31'},{expenseCents:0.1}])assert.throws(()=>ingestEvent(db,{...e,payload:{...e.payload,...p}}),/Invalid bill/);assert.equal(db.prepare('SELECT COUNT(*) n FROM spend_events').get().n,0);}finally{db.close();}});
