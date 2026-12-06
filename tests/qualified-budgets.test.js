'use strict';
const {test}=require('node:test'),assert=require('node:assert/strict');
const {openStore}=require('../src/store'),{ingestEvent}=require('../src/ingest'),{saveBudget,assessQualified}=require('../src/qualified-budgets'),{upsertBudget,assessBudgets}=require('../src/budgets');
const tenant='buyer-a',base={tenantId:tenant,source:'mypos',sourceVersion:1,occurredAt:'2026-12-05T12:00:00.000Z',actorId:'1',locationId:'1',departmentId:'D'};
const budget={scopeType:'company',scopeId:'all',currency:'JMD',periodStart:'2026-12-01',periodEnd:'2026-12-31',amountCents:100000};
function purchase(db,id,type,value,extra={}){return ingestEvent(db,{...base,id,sourceRecordId:id,type,payload:{currency:'JMD',supplierId:'1',items:[{sku:'X',quantity:1,unitCost:value,lineTotal:value,lineCost:value,trackedValue:value}]},...extra});}
function bill(db,id,version,expense,paid,extra={}){return ingestEvent(db,{...base,id:id+'-'+version,sourceRecordId:'operating-bill:'+id,sourceVersion:version,type:'expense.bill.snapshot',payload:{currency:'JMD',categoryCode:'5600',vendorId:'1',billDate:'2026-12-01',dueDate:'2026-12-20',expenseCents:expense,taxCents:15000,paidCents:paid,status:paid===expense+15000?'paid':paid?'part_paid':'approved'},...extra});}
test('requested, acquisition, consumption and operating expense never form one spend total',()=>{const db=openStore(':memory:');try{
 for(const basis of ['acquisition','consumption','operating_expense'])saveBudget(db,tenant,{...budget,basis});
 purchase(db,'requested','purchase.requested',1500);purchase(db,'receipt','purchase.received',900);purchase(db,'usage','consumable.issued',400);
 purchase(db,'future','purchase.received',800,{occurredAt:'2026-12-20T00:00:00.000Z'});
 bill(db,'1',1,110000,0);bill(db,'1',2,110000,125000,{occurredAt:'2027-01-03T00:00:00.000Z'});
 const rows=Object.fromEntries(assessQualified(db,tenant,'2026-12-10').results.map(r=>[r.basis,r]));
 assert.equal(rows.acquisition.spentCents,90000);assert.equal(rows.acquisition.requestedEvidenceCents,150000);assert.equal(rows.acquisition.status,'near_limit');
 assert.equal(rows.consumption.spentCents,40000);assert.equal(rows.operating_expense.spentCents,110000);assert.equal(rows.operating_expense.status,'exceeded');assert.equal(rows.operating_expense.remainingCents,-10000);
 upsertBudget(db,{tenantId:tenant,scopeType:'location',scopeId:'1',currency:'JMD',periodStart:'2026-12-01T00:00:00.000Z',periodEnd:'2026-12-31T23:59:59.999Z',amount:1000});
 assert.equal(assessBudgets(db,tenant,'2026-12-10T00:00:00.000Z')[0].spent,1500);
 assert.equal(assessQualified(db,'buyer-b','2026-12-10').results.length,0);
 }finally{db.close();}});
test('branch, category, vendor and currency scope; no evidence distinguished from zero expense',()=>{const db=openStore(':memory:');try{
 for(const [scopeType,scopeId,currency] of [['location','1','JMD'],['location','2','JMD'],['category','5600','JMD'],['vendor','1','JMD'],['company','all','USD']])saveBudget(db,tenant,{...budget,basis:'operating_expense',scopeType,scopeId,currency});
 bill(db,'1',1,100000,0);
 const rows=assessQualified(db,tenant,'2026-12-10').results;
 for(const r of rows){const matches=r.currency==='JMD'&&r.scopeId!=='2';assert.equal(r.spentCents,matches?100000:0);assert.equal(r.status,matches?'at_limit':'waiting_for_evidence');}
 }finally{db.close();}});
test('strict budget validation, overlapping periods, exact period revision and zero limit',()=>{const db=openStore(':memory:');try{
 const b={...budget,basis:'operating_expense'};
 for(const bad of [{basis:'all'},{scopeType:'unknown',scopeId:'D'},{amountCents:-1},{amountCents:1.5},{periodStart:'2026-02-30'},{currency:'JPY'},{scopeId:'other'}])assert.throws(()=>saveBudget(db,tenant,{...b,...bad}));
 saveBudget(db,tenant,b);assert.throws(()=>saveBudget(db,tenant,{...b,periodStart:'2026-12-15'}),/Overlapping/);
 saveBudget(db,tenant,{...b,amountCents:0});assert.equal(db.prepare('SELECT COUNT(*) n FROM qualified_budgets').get().n,1);
 bill(db,'1',1,1,0);assert.equal(assessQualified(db,tenant,'2026-12-10').results[0].status,'exceeded');
 }finally{db.close();}});

test('department allocation budgets conserve expense, exclude tax/payments and disclose missing allocation evidence',()=>{const db=openStore(':memory:');try{
 for(const [scopeType,scopeId] of [['company','all'],['location','1'],['department','1'],['department','2'],['department','3']])saveBudget(db,tenant,{...budget,basis:'operating_expense',scopeType,scopeId,amountCents:scopeId==='1'&&scopeType==='department'?50000:100000});
 const payload={currency:'JMD',categoryCode:'5600',vendorId:'1',billDate:'2026-12-01',dueDate:'2026-12-20',expenseCents:100000,taxCents:15000,paidCents:0,status:'approved',allocations:[{departmentId:'1',amountCents:60000},{departmentId:'2',amountCents:40000}]};
 bill(db,'1',1,100000,0,{payload});
 bill(db,'1',2,100000,115000,{payload:{...payload,paidCents:115000,status:'paid'}});
 bill(db,'2',1,10000,0);
 const rows=Object.fromEntries(assessQualified(db,tenant,'2026-12-10').results.map(r=>[r.scopeType+':'+r.scopeId,r]));
 assert.equal(rows['company:all'].spentCents,110000);assert.equal(rows['location:1'].spentCents,110000);
 assert.equal(rows['department:1'].spentCents,60000);assert.equal(rows['department:1'].status,'exceeded');
 assert.equal(rows['department:2'].spentCents,40000);assert.equal(rows['department:2'].status,'allocation_incomplete');
 assert.equal(rows['department:3'].spentCents,0);assert.equal(rows['department:3'].status,'allocation_incomplete');
 assert.equal(rows['department:2'].unallocatedCompanyExpenseCents,10000);
 assert.equal(bill(db,'1',3,100000,115000,{payload:{...payload,paidCents:115000,status:'paid',allocations:[{departmentId:'1',amountCents:100000}]}}).status,'conflict');
 assert.equal(bill(db,'1',4,100000,0,{payload}).status,'conflict');
 for(const allocations of [[],[{departmentId:'1',amountCents:99999}],[{departmentId:'1',amountCents:50000},{departmentId:'1',amountCents:50000}],[{departmentId:'1',amountCents:100001}]]){
  assert.throws(()=>bill(db,'3',1,100000,0,{payload:{...payload,allocations}}),/Invalid bill evidence/);
 }
 }finally{db.close();}});
