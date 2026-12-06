const test=require('node:test');
const assert=require('node:assert/strict');
const {randomBytes}=require('node:crypto');
const {spawnSync}=require('node:child_process');
const path=require('node:path');
process.env.NODE_ENV='production';
process.env.SPENDOS_DB=':memory:';
process.env.SPENDOS_TENANT_ID='buyer-a';
process.env.SPENDOS_API_KEY=randomBytes(24).toString('hex');
process.env.SPENDOS_UI_USER='finance';
process.env.SPENDOS_UI_PASSWORD=randomBytes(24).toString('hex');
process.env.SPENDOS_SESSION_SECRET=randomBytes(32).toString('hex');
const {server,db}=require('../src/server');
const auth={authorization:'Bearer '+process.env.SPENDOS_API_KEY};
let base;
test.before(async()=>{await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));base='http://127.0.0.1:'+server.address().port;});
test.after(async()=>{await new Promise(resolve=>server.close(resolve));db.close();});
const event={id:'receipt-a',type:'purchase.received',tenantId:'buyer-a',source:'mypos',sourceRecordId:'receipt-1',sourceVersion:1,occurredAt:'2026-12-04T12:00:00.000Z',actorId:'employee-1',locationId:'branch-1',payload:{currency:'JMD',supplierId:'supplier-1',items:[{sku:'SKU-1',quantity:2,unitCost:100,lineCost:200}]}};
async function post(route,body,headers=auth){return fetch(base+route,{method:'POST',headers:{...headers,'content-type':'application/json'},body:JSON.stringify(body)});}
test('production refuses unspecified tenant even with credentials',()=>{
 const env={...process.env};delete env.SPENDOS_TENANT_ID;
 const result=spawnSync(process.execPath,['-e','require("./src/server")'],{cwd:path.join(__dirname,'..'),env,encoding:'utf8'});
 assert.notEqual(result.status,0);assert.match(result.stderr,/Explicit SPENDOS_TENANT_ID/);
});
test('bearer cannot submit evidence for another buyer; wrong idempotency key denied',async()=>{
 assert.equal((await post('/v1/events',{...event,tenantId:'buyer-b'})).status,403);
 assert.equal((await post('/v1/events',event,{...auth,'idempotency-key':'other'})).status,400);
 assert.equal(db.prepare('SELECT COUNT(*) n FROM spend_events').get().n,0);
});
test('all management read and mutation routes reject cross-tenant credentials',async()=>{
 const reads=['system/status','management/dashboard','savings/opportunities','budgets/status','budgets/qualified','expenses/review','suppliers/prices','savings/opportunities/1','savings/leakage/cases/1','savings/leakage','savings/attention','savings/targets/performance','savings/verified-rollup','costs/trend','costs/portfolio','costs/coverage','costs/target'];
 for(const route of reads)assert.equal((await fetch(base+'/v1/'+route+'?tenantId=buyer-b',{headers:auth})).status,403,route);
 const writes=['budgets/qualified','savings/opportunities/1/actions','savings/opportunities/1/verify','savings/leakage/cases/1/state','savings/leakage/cases/1/verify','savings/leakage/cases','savings/targets','savings/run'];
 for(const route of writes)assert.equal((await post('/v1/'+route+'?tenantId=buyer-b',{})).status,403,route);
 assert.equal((await post('/v1/budgets',{tenantId:'buyer-b'})).status,403);
 assert.equal(db.prepare('SELECT COUNT(*) n FROM budgets').get().n,0);
});
test('duplicate, malformed and missing tenant queries are rejected',async()=>{
 for(const q of ['','?tenantId=','?tenantId=buyer-a&tenantId=buyer-b','?tenantId=buyer-a&%74enantId=buyer-b','?tenantId=%ZZ','?tenantId=buyer-a&sku=%ZZ','?%74enantId=buyer-a']){
  assert.equal((await fetch(base+'/v1/system/status'+q,{headers:auth})).status,400,q);
 }
 assert.equal((await fetch(base+'/v1/system/status?tenantId=buyer%2Da',{headers:auth})).status,200);
});
test('signed management session has identical tenant restrictions',async()=>{
 const login=await post('/ui/login',{username:'finance',password:process.env.SPENDOS_UI_PASSWORD},{});
 assert.equal(login.status,200);
 const cookie=login.headers.get('set-cookie').split(';')[0];
 assert.equal((await fetch(base+'/v1/management/dashboard?tenantId=buyer-a',{headers:{cookie}})).status,200);
 assert.equal((await fetch(base+'/v1/management/dashboard?tenantId=buyer-b',{headers:{cookie}})).status,403);
 assert.equal((await post('/v1/budgets',{tenantId:'buyer-b'},{cookie})).status,403);
 assert.equal((await post('/v1/events',event,{cookie})).status,401);
});
test('exact replay accepted as duplicate; changed payload or metadata conflicts',async()=>{
 let r=await post('/v1/events',event);assert.equal(r.status,202);
 r=await post('/v1/events',{...event,payload:{items:event.payload.items,supplierId:'supplier-1',currency:'JMD'}});assert.equal(r.status,200);assert.equal((await r.json()).status,'duplicate');
 const changed=structuredClone(event);changed.payload.items[0].lineCost=999;
 for(const item of [changed,{...event,actorId:'employee-2'},{...event,occurredAt:'2026-12-04T13:00:00.000Z'},{...event,sourceRecordId:'receipt-2'},{...event,sourceVersion:2}]){
  r=await post('/v1/events',item);assert.equal(r.status,409);assert.equal((await r.json()).status,'conflict');
 }
 assert.equal(db.prepare('SELECT COUNT(*) n FROM spend_events').get().n,1);
 assert.equal(db.prepare('SELECT SUM(amount) n FROM spend_facts').get().n,200);
});
test('new version stays current, older immutable replay stays stale, altered older evidence conflicts',async()=>{
 const v2={...event,id:'receipt-a-v2',sourceVersion:2};
 assert.equal((await post('/v1/events',v2)).status,202);
 let r=await post('/v1/events',event);assert.equal(r.status,409);assert.equal((await r.json()).status,'stale');
 r=await post('/v1/events',{...event,locationId:'branch-2'});assert.equal(r.status,409);assert.equal((await r.json()).status,'conflict');
 assert.equal(db.prepare('SELECT COUNT(*) n FROM spend_events').get().n,2);
});
test('same identifier held by a different source/tenant is never acknowledged as duplicate',()=>{
 const {ingestEvent}=require('../src/ingest');
 const other={...event,tenantId:'buyer-b'};
 assert.equal(ingestEvent(db,other).status,'conflict');
 assert.equal(db.prepare("SELECT COUNT(*) n FROM spend_events WHERE tenant_id='buyer-b'").get().n,0);
});
