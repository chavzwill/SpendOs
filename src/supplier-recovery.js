'use strict';
const TYPE='supplier.recovery.snapshot';
const FIELDS=['dispatchedCarryingCents','creditedCarryingCents','merchandiseCreditCents','recoverableTaxCreditCents','expenseTaxCreditCents','appliedCents','refundedCents'];
function invalid(){throw Object.assign(new Error('Invalid supplier recovery evidence'),{statusCode:400});}
function validateRecovery(event){
 const p=event.payload;
 if(event.source!=='mypos'||!/^consumable-return:[1-9]\d*$/.test(event.sourceRecordId)||!p||typeof p!=='object'||
 !/^[A-Z]{3}$/.test(p.currency||'')||typeof p.supplierId!=='string'||!p.supplierId||!event.locationId||!event.actorId||!Number.isFinite(Date.parse(event.occurredAt)))invalid();
 for(const field of FIELDS)if(!Number.isSafeInteger(p[field])||p[field]<0)invalid();
 const tax=p.recoverableTaxCreditCents+p.expenseTaxCreditCents,total=p.merchandiseCreditCents+tax,settled=p.appliedCents+p.refundedCents;
 if(!Number.isSafeInteger(total)||!Number.isSafeInteger(settled)||settled>total||p.creditedCarryingCents>p.dispatchedCarryingCents)invalid();
 if(Object.keys(p).some(k=>!['currency','supplierId',...FIELDS].includes(k)))invalid();
}
function recoverySnapshot(db,tenant){
 const rows=db.prepare(`SELECT e.id,e.source_record_id,e.source_version,e.location_id,e.occurred_at,e.payload_json
 FROM spend_events e JOIN source_versions v ON v.tenant_id=e.tenant_id AND v.source=e.source
 AND v.source_record_id=e.source_record_id AND v.event_type=e.event_type AND v.latest_event_id=e.id
 WHERE e.tenant_id=? AND e.event_type=? ORDER BY e.source_record_id`).all(tenant,TYPE);
 const groups=new Map();
 const returns=rows.map(row=>{
  const p=JSON.parse(row.payload_json);
  const total=p.merchandiseCreditCents+p.recoverableTaxCreditCents+p.expenseTaxCreditCents;
  const record={returnId:row.source_record_id,version:row.source_version,branchId:row.location_id,updatedAt:row.occurred_at,...p,
   postedCreditCents:total,unsettledCreditCents:total-p.appliedCents-p.refundedCents,
   uncreditedCarryingCents:p.dispatchedCarryingCents-p.creditedCarryingCents,
   merchandiseVarianceCents:p.merchandiseCreditCents-p.creditedCarryingCents};
  const group=groups.get(p.currency)||{currency:p.currency,returnCount:0};
  group.returnCount++;
  for(const field of [...FIELDS,'postedCreditCents','unsettledCreditCents','uncreditedCarryingCents','merchandiseVarianceCents']){
   const n=(group[field]||0)+record[field];
   if(!Number.isSafeInteger(n))throw Error('Recovery aggregate exceeds safe cents');
   group[field]=n;
  }
  groups.set(p.currency,group);return record;
 });
 return {tenantId:tenant,evidenceState:returns.length?'received':'waiting_for_evidence',currencies:[...groups.values()],returns};
}
module.exports={TYPE,validateRecovery,recoverySnapshot};
