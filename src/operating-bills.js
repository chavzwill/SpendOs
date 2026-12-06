'use strict';
const TYPE='expense.bill.snapshot';
function validateBill(event){
 const p=event.payload;
 const invalid=()=>{throw Object.assign(new Error('Invalid bill evidence'),{statusCode:400});};
 if(event.source!=='mypos'||!/^operating-bill:[1-9]\d*$/.test(event.sourceRecordId)||!event.actorId||!event.locationId||!p||
 !/^[A-Z]{3}$/.test(p.currency||'')||!/^\d{4}$/.test(p.categoryCode||'')||!p.vendorId||
 !['approved','part_paid','paid'].includes(p.status))invalid();
 for(const k of ['billDate','dueDate'])if(typeof p[k]!=='string'||!/^\d{4}-\d{2}-\d{2}$/.test(p[k])||!Number.isFinite(Date.parse(p[k]))||new Date(p[k]).toISOString().slice(0,10)!==p[k])invalid();
 for(const k of ['expenseCents','taxCents','paidCents'])if(!Number.isSafeInteger(p[k])||p[k]<0)invalid();
 const total=p.expenseCents+p.taxCents;
 if(!Number.isSafeInteger(total)||total<=0||p.expenseCents<=0||p.paidCents>total||p.dueDate<p.billDate||
 p.status!==(p.paidCents===total?'paid':p.paidCents?'part_paid':'approved'))invalid();
 if(Object.keys(p).some(k=>!['currency','categoryCode','vendorId','status','billDate','dueDate','expenseCents','taxCents','paidCents','allocations'].includes(k)))invalid();
 if(Object.hasOwn(p,'allocations')){
  if(!Array.isArray(p.allocations)||p.allocations.length<1||p.allocations.length>100)invalid();
  let sum=0n;const ids=new Set();
  for(const a of p.allocations){
   if(!a||typeof a.departmentId!=='string'||!/^[1-9]\d{0,15}$/.test(a.departmentId)||!Number.isSafeInteger(Number(a.departmentId))||ids.has(a.departmentId)||!Number.isSafeInteger(a.amountCents)||a.amountCents<=0||Object.keys(a).some(k=>!['departmentId','amountCents'].includes(k)))invalid();
   ids.add(a.departmentId);sum+=BigInt(a.amountCents);
  }
  if(sum!==BigInt(p.expenseCents))invalid();
 }
}
function billSnapshot(db,tenant){
 const rows=db.prepare(`SELECT e.source_record_id,e.source_version,e.location_id,e.payload_json FROM spend_events e JOIN source_versions v
 ON v.tenant_id=e.tenant_id AND v.source=e.source AND v.source_record_id=e.source_record_id AND v.event_type=e.event_type AND v.latest_event_id=e.id
 WHERE e.tenant_id=? AND e.event_type=? ORDER BY e.source_record_id`).all(tenant,TYPE);
 const sums=new Map(),bills=rows.map(r=>{
  const p=JSON.parse(r.payload_json);const total=p.expenseCents+p.taxCents;
  const item={billId:r.source_record_id,version:r.source_version,branchId:r.location_id,...p,totalCents:total,outstandingCents:total-p.paidCents};
  const g=sums.get(p.currency)||{currency:p.currency,billCount:0,expenseCents:0,taxCents:0,paidCents:0,outstandingCents:0};
  g.billCount++;for(const k of ['expenseCents','taxCents','paidCents','outstandingCents']){g[k]+=item[k];if(!Number.isSafeInteger(g[k]))throw Error('Aggregate overflow');}sums.set(p.currency,g);
  return item;
 });
 return {tenantId:tenant,evidenceState:bills.length?'received':'waiting_for_evidence',currencies:[...sums.values()],bills};
}
function billRevisionMatches(previous,event){
 const old=JSON.parse(previous.payload_json),next=event.payload;
 if(previous.location_id!==event.locationId||next.paidCents<old.paidCents)return false;
 for(const k of ['currency','categoryCode','vendorId','billDate','dueDate','expenseCents','taxCents'])if(old[k]!==next[k])return false;
 const canonical=p=>JSON.stringify((p.allocations||[]).map(a=>[a.departmentId,a.amountCents]).sort((a,b)=>a[0].localeCompare(b[0])));
 return canonical(old)===canonical(next);
}
module.exports={TYPE,validateBill,billSnapshot,billRevisionMatches};
