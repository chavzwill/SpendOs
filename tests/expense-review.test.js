'use strict';
const {test}=require('node:test'),assert=require('node:assert/strict');
const {openStore}=require('../src/store'),{ingestEvent}=require('../src/ingest'),{expenseReview}=require('../src/expense-review');
const tenant='buyer-a';
function bill(db,id,month,expense,extra={},version=1){
 const date=month+'-10';
 const payload={currency:'JMD',categoryCode:'5600',vendorId:'1',status:'approved',billDate:date,dueDate:date,expenseCents:expense,taxCents:15000,paidCents:0,...extra.payload};
 return ingestEvent(db,{id:tenant+'-'+id+'-'+version+'-'+(extra.tenantId||tenant),type:'expense.bill.snapshot',tenantId:tenant,source:'mypos',sourceRecordId:'operating-bill:'+id,sourceVersion:version,occurredAt:date+'T12:00:00.000Z',actorId:'1',locationId:'1',...extra,payload});
}
test('completed month totals compared to median, payment revisions and tax excluded',()=>{const db=openStore(':memory:');try{
 bill(db,1,'2026-08',100000);bill(db,2,'2026-09',110000);bill(db,3,'2026-10',90000);
 bill(db,4,'2026-11',80000);bill(db,5,'2026-11',60000);
 bill(db,4,'2026-11',80000,{payload:{paidCents:95000,status:'paid'}},2);
 bill(db,6,'2026-12',900000);
 const r=expenseReview(db,tenant,'2026-12-05');assert.equal(r.comparisonMonth,'2026-11');assert.equal(r.signals.length,1);
 const s=r.signals[0];assert.equal(s.baselineCents,100000);assert.equal(s.actualCents,140000);assert.equal(s.increaseCents,40000);assert.equal(s.increaseBps,4000);assert.equal(s.currentBillIds.length,2);
 assert.deepEqual(expenseReview(db,tenant,'2026-12-31').signals,r.signals);
 assert.equal(db.prepare('SELECT COUNT(*) n FROM savings_opportunities').get().n,0);
 }finally{db.close();}});
test('missing months, separate currency, vendor, category, branch and tenant do not manufacture a baseline',()=>{const db=openStore(':memory:');try{
 bill(db,1,'2026-08',100000);bill(db,2,'2026-09',100000);bill(db,3,'2026-11',300000);
 bill(db,4,'2026-10',100000,{payload:{currency:'USD'}});
 bill(db,5,'2026-10',100000,{payload:{vendorId:'2'}});
 bill(db,6,'2026-10',100000,{payload:{categoryCode:'5610'}});
 bill(db,7,'2026-10',100000,{locationId:'2'});
 bill(db,8,'2026-10',100000,{tenantId:'buyer-b'});
 const r=expenseReview(db,tenant,'2026-12-01');assert.equal(r.signals.length,0);assert.equal(r.coverage.groups,5);assert.equal(r.coverage.insufficientHistory,1);assert.equal(r.coverage.noCurrentEvidence,4);assert.equal(r.coverage.comparable,0);
 }finally{db.close();}});
test('threshold boundary, year rollover and no alert on stable or lower cost',()=>{const db=openStore(':memory:');try{
 for(let i=0;i<3;i++)bill(db,i+1,['2026-09','2026-10','2026-11'][i],1000);
 bill(db,4,'2026-12',1199);assert.equal(expenseReview(db,tenant,'2027-01-01').signals.length,0);
 bill(db,5,'2026-12',1);assert.equal(expenseReview(db,tenant,'2027-01-01').signals[0].increaseBps,2000);
 assert.throws(()=>expenseReview(db,tenant,'2026-02-30'),/Invalid/);
 }finally{db.close();}});

test('supplier price drift compares only same SKU, supplier and currency',()=>{const db=openStore(':memory:');try{
 const {detectPriceDrift}=require('../src/opportunities');
 const event=(id,supplierId,currency,unitCost,day)=>({id,type:'purchase.requested',tenantId:tenant,source:'mypos',sourceRecordId:id,sourceVersion:1,occurredAt:'2026-11-'+day+'T00:00:00.000Z',payload:{currency,supplierId,items:[{sku:'X',quantity:1,unitCost,lineTotal:unitCost}]}});
 ingestEvent(db,event('a','S1','USD',10,'01'));ingestEvent(db,event('b','S1','JMD',1500,'02'));ingestEvent(db,event('c','S2','JMD',2000,'03'));
 assert.equal(detectPriceDrift(db,tenant).length,0);
 ingestEvent(db,event('d','S1','JMD',1800,'04'));
 const rows=detectPriceDrift(db,tenant);assert.equal(rows.length,1);assert.equal(rows[0].supplierId,'S1');assert.equal(rows[0].currency,'JMD');assert.equal(rows[0].baselineUnitAmount,1500);assert.equal(rows[0].latestUnitAmount,1800);
 }finally{db.close();}});
