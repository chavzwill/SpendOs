'use strict';
const {latestFactWhere}=require('./analytics');
const {billSnapshot}=require('./operating-bills');
const bases=Object.freeze({acquisition:['company','location','department','supplier'],consumption:['company','location','department'],operating_expense:['company','location','category','vendor','department']});
function invalid(message){throw Object.assign(Error(message),{statusCode:400});}
function date(v){if(typeof v!=='string'||!/^\d{4}-\d{2}-\d{2}$/.test(v)||!Number.isFinite(Date.parse(v))||new Date(v).toISOString().slice(0,10)!==v)invalid('Invalid calendar date');return v;}
function str(v){if(typeof v!=='string'||!v||v!==v.trim()||v.length>128||/[\u0000-\u001f\u007f]/.test(v))invalid('Invalid scope identity');return v;}
function add(a,b){const n=a+b;if(!Number.isSafeInteger(n))throw Object.assign(Error('Budget evidence exceeds safe cents'),{statusCode:409});return n;}
function amount(v){const n=Math.round(Number(v)*100);if(v==null||!Number.isFinite(Number(v))||!Number.isSafeInteger(n)||n<0||Math.abs(Number(v)-n/100)>1e-7)throw Object.assign(Error('Budget evidence is not nonnegative whole cents'),{statusCode:409});return n;}
function saveBudget(db,tenant,b){
 str(tenant);if(!b||typeof b!=='object'||!Object.hasOwn(bases,b.basis)||!bases[b.basis].includes(b.scopeType))invalid('Unsupported budget basis or scope');
 const scope=str(b.scopeId);if(b.scopeType==='company'&&scope!=='all')invalid('Company scope must be all');
 if(b.scopeType==='category'&&!/^\d{4}$/.test(scope))invalid('Invalid expense category');
 if(!/^[A-Z]{3}$/.test(b.currency||'')||new Intl.NumberFormat('en',{style:'currency',currency:b.currency}).resolvedOptions().maximumFractionDigits!==2)invalid('Explicit two-decimal currency required');
 const start=date(b.periodStart),end=date(b.periodEnd);
 if(end<start||(Date.parse(end)-Date.parse(start))/86400000>366)invalid('Budget period must be at most 367 calendar days');
 if(!Number.isSafeInteger(b.amountCents)||b.amountCents<0)invalid('Budget amount must be safe whole cents');
 // Exact-period revision is permitted. Overlapping periods for the same
 // basis/scope/currency are rejected so they cannot look like separate limits.
 db.exec('BEGIN IMMEDIATE');try{
 const overlap=db.prepare(`SELECT id FROM qualified_budgets WHERE tenant_id=? AND basis=? AND scope_type=? AND scope_id=? AND currency=?
 AND period_start<=? AND period_end>=? AND NOT(period_start=? AND period_end=?)`).get(tenant,b.basis,b.scopeType,scope,b.currency,end,start,start,end);
 if(overlap)throw Object.assign(Error('Overlapping budget period'),{statusCode:409});
 db.prepare(`INSERT INTO qualified_budgets(tenant_id,basis,scope_type,scope_id,currency,period_start,period_end,amount_cents)
 VALUES(?,?,?,?,?,?,?,?) ON CONFLICT(tenant_id,basis,scope_type,scope_id,currency,period_start,period_end) DO UPDATE SET amount_cents=excluded.amount_cents`).run(tenant,b.basis,b.scopeType,scope,b.currency,start,end,b.amountCents);
 db.exec('COMMIT');
 }catch(e){db.exec('ROLLBACK');throw e;}
}
function assessQualified(db,tenant,asOf=new Date().toISOString().slice(0,10)){
 date(asOf);const budgets=db.prepare('SELECT * FROM qualified_budgets WHERE tenant_id=? AND period_start<=? AND period_end>=? ORDER BY basis,scope_type,scope_id,id').all(tenant,asOf,asOf);
 const bills=budgets.some(b=>b.basis==='operating_expense')?billSnapshot(db,tenant).bills:[];
 const results=budgets.map(b=>{
 let spent=0,count=0,requested=0,unallocated=0,unallocatedCount=0;
 if(b.basis==='operating_expense'){
  for(const p of bills){if(p.currency!==b.currency||p.billDate<b.period_start||p.billDate>asOf)continue;
   if(b.scope_type==='location'&&p.branchId!==b.scope_id||b.scope_type==='category'&&p.categoryCode!==b.scope_id||b.scope_type==='vendor'&&p.vendorId!==b.scope_id)continue;
   if(b.scope_type==='department'){
    if(!p.allocations){unallocated=add(unallocated,p.expenseCents);unallocatedCount++;continue;}
    const allocation=p.allocations.find(a=>a.departmentId===b.scope_id);
    if(allocation){spent=add(spent,allocation.amountCents);count++;}
   }else{spent=add(spent,p.expenseCents);count++;}
  }
 }else{
  const col={location:'location_id',department:'department_id',supplier:'supplier_id'}[b.scope_type];
  const args=[tenant,b.currency,b.period_start,asOf];let where='';
  if(col){where=' AND f.'+col+'=?';args.push(b.scope_id);}
  const rows=db.prepare(`SELECT f.state,f.amount FROM spend_facts f WHERE f.tenant_id=? AND f.currency=? AND substr(f.occurred_at,1,10) BETWEEN ? AND ?
    AND ${latestFactWhere('f')}${where} AND f.state IN ('actual','consumed','requested')`).all(...args);
  for(const r of rows){
   if(r.state===(b.basis==='acquisition'?'actual':'consumed')){spent=add(spent,amount(r.amount));count++;}
   else if(b.basis==='acquisition'&&r.state==='requested')requested=add(requested,amount(r.amount));
  }
 }
 const limit=Number(b.amount_cents),remaining=add(limit,-spent);
 const status=spent>limit?'exceeded':b.basis==='operating_expense'&&b.scope_type==='department'&&unallocatedCount>0?'allocation_incomplete':count===0?'waiting_for_evidence':spent===limit?'at_limit':BigInt(spent)*10n>=BigInt(limit)*9n?'near_limit':'within_budget';
 return {id:b.id,basis:b.basis,scopeType:b.scope_type,scopeId:b.scope_id,currency:b.currency,periodStart:b.period_start,periodEnd:b.period_end,budgetCents:limit,spentCents:spent,remainingCents:remaining,evidenceCount:count,...(b.basis==='operating_expense'&&b.scope_type==='department'?{unallocatedCompanyExpenseCents:unallocated,unallocatedCompanyBillCount:unallocatedCount,allocationCoverage:unallocatedCount?'incomplete':'no_unallocated_bill_evidence'}:{}),requestedEvidenceCents:b.basis==='acquisition'?requested:null,utilization:limit?spent/limit:null,status};
 });
 return {tenantId:tenant,asOf,basis:'Latest received evidence through selected transaction/bill date; not historical knowledge as of that date. Separate budget bases and overlapping scopes are not additive. Department expense budgets count only explicitly allocated expense; unallocated company bills are reported as a coverage gap, not charged to each department. Requested evidence is not outstanding commitment or actual spending. Operating expense excludes recoverable tax, settlement, payroll not entered as bills, and other unconnected ledger sources.',results};
}
module.exports={saveBudget,assessQualified};
