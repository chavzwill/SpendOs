'use strict';
const {billSnapshot}=require('./operating-bills');
function invalid(message){throw Object.assign(Error(message),{statusCode:400});}
function safe(n){if(n>BigInt(Number.MAX_SAFE_INTEGER)||n<0n)throw Object.assign(Error('Expense evidence exceeds safe cents'),{statusCode:409});return Number(n);}
function date(v){if(typeof v!=='string'||!/^\d{4}-\d{2}-\d{2}$/.test(v)||!Number.isFinite(Date.parse(v))||new Date(v).toISOString().slice(0,10)!==v||v<'1901-01-01'||v>'9998-12-31')invalid('Invalid comparison date');return v;}
function monthShift(month,offset){const [y,m]=month.split('-').map(Number);return new Date(Date.UTC(y,m-1+offset,1)).toISOString().slice(0,7);}
function expenseReview(db,tenant,asOf=new Date().toISOString().slice(0,10)){
 date(asOf);
 // Compare only completed calendar months, not partial current months.
 const current=monthShift(asOf.slice(0,7),-1);
 const previous=[-3,-2,-1].map(n=>monthShift(current,n));
 const months=[...previous,current],groups=new Map();
 for(const b of billSnapshot(db,tenant).bills){
  const month=b.billDate.slice(0,7);
  if(!months.includes(month))continue;
  const key=JSON.stringify([b.branchId,b.vendorId,b.categoryCode,b.currency]);
  if(!groups.has(key))groups.set(key,{branchId:b.branchId,vendorId:b.vendorId,categoryCode:b.categoryCode,currency:b.currency,monthly:new Map()});
  const g=groups.get(key);
  if(!g.monthly.has(month))g.monthly.set(month,{amount:0n,ids:[]});
  const m=g.monthly.get(month);m.amount+=BigInt(b.expenseCents);safe(m.amount);m.ids.push(b.billId);
 }
 const signals=[],coverage={groups:groups.size,comparable:0,insufficientHistory:0,noCurrentEvidence:0};
 for(const g of groups.values()){
  if(!g.monthly.has(current)){coverage.noCurrentEvidence++;continue;}
  if(previous.some(m=>!g.monthly.has(m))){coverage.insufficientHistory++;continue;}
  const baseline=previous.map(m=>g.monthly.get(m).amount).sort((a,b)=>a<b?-1:a>b?1:0)[1],actual=g.monthly.get(current).amount;
  if(baseline<=0n){coverage.insufficientHistory++;continue;}
  coverage.comparable++;
  const delta=actual-baseline;
  // 20% increase and at least one major currency unit; thresholds are
  // qualification defaults, not a claim that the increase is avoidable.
  if(delta<100n||delta*10000n<baseline*2000n)continue;
  signals.push({kind:'monthly_expense_increase',reviewKey:JSON.stringify([g.branchId,g.vendorId,g.categoryCode,g.currency,current]),branchId:g.branchId,vendorId:g.vendorId,categoryCode:g.categoryCode,currency:g.currency,month:current,baselineCents:safe(baseline),actualCents:safe(actual),increaseCents:safe(delta),increaseBps:safe(delta*10000n/baseline),status:'review_required',baselineMonths:previous.map(month=>({month,amountCents:safe(g.monthly.get(month).amount),billIds:g.monthly.get(month).ids.sort()})),currentBillIds:g.monthly.get(current).ids.sort(),reviewReasons:['Check billing period, consumption, tariff changes, one-off expenses and duplicate documentation.']});
 }
 signals.sort((a,b)=>a.currency.localeCompare(b.currency)||b.increaseCents-a.increaseCents||a.reviewKey.localeCompare(b.reviewKey));
 return {tenantId:tenant,asOf,comparisonMonth:current,baselineMonths:previous,thresholds:{increaseBps:2000,minimumIncreaseCents:100},coverage,signals,basis:'Latest approved bill expense evidence by bill date, complete calendar months only. Three consecutive prior observed months, median of monthly totals. Missing months are not zero. No recoverable tax or settlement counted. Vendor/category/branch/currency grouped; individual account, service period, usage and tariff are not known. Review signal, not verified savings, fraud or evidence of avoidable cost.'};
}
module.exports={expenseReview};
