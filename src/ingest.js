const {TYPE,validateRecovery}=require('./supplier-recovery');
const {TYPE:BILL_TYPE,validateBill,billRevisionMatches}=require('./operating-bills');
const { isDeepStrictEqual } = require('node:util');
const { getLatestVersion, insertEvent, setLatestVersion } = require('./store');
const { factsFromEvent, allocationFactsFromEvent, insertFacts, insertAllocationFacts } = require('./facts');

function validateEvent(event) {
  const required = ['id','type','occurredAt','tenantId','source','sourceRecordId','sourceVersion'];
  for (const key of required) {
    if (event?.[key] === undefined || event[key] === null || event[key] === '') {
      throw Object.assign(new Error(`Missing required field: ${key}`), { statusCode: 400 });
    }
  }
  if (!Number.isSafeInteger(Number(event.sourceVersion)) || Number(event.sourceVersion) < 1) {
    throw Object.assign(new Error('sourceVersion must be a positive integer'), { statusCode: 400 });
  }
  for(const key of required.filter(k=>k!=='sourceVersion')){
    if(typeof event[key]!=='string') throw Object.assign(new Error('Invalid field: '+key),{statusCode:400});
  }
  for(const key of ['actorId','locationId','departmentId']){
    if(event[key]!=null && typeof event[key]!=='string') throw Object.assign(new Error('Invalid field: '+key),{statusCode:400});
  }
  if(event.payload!=null && (typeof event.payload!=='object'||Array.isArray(event.payload))) throw Object.assign(new Error('Invalid payload'),{statusCode:400});
}

function storedEvidenceMatches(row,event){
  return row.tenant_id===event.tenantId && row.event_type===event.type &&
    row.source===event.source && row.source_record_id===event.sourceRecordId &&
    Number(row.source_version)===Number(event.sourceVersion) &&
    row.occurred_at===event.occurredAt && row.actor_id===(event.actorId||null) &&
    row.location_id===(event.locationId||null) && row.department_id===(event.departmentId||null) &&
    isDeepStrictEqual(JSON.parse(row.payload_json),JSON.parse(JSON.stringify(event.payload||{})));
}

function ingestEvent(db, event) {
  validateEvent(event);
  if(event.type===TYPE)validateRecovery(event);
  if(event.type===BILL_TYPE)validateBill(event);
  // Acquire the write lock before checking identity/version; competing SQLite
  // writers cannot both observe an absent event and acknowledge conflicting data.
  db.exec('BEGIN IMMEDIATE');
  try {
    const latest=getLatestVersion(db,event);
    const version=Number(event.sourceVersion);
    const latestVersion=latest?Number(latest.latest_version):version;
    const existing=db.prepare('SELECT * FROM spend_events WHERE id=?').get(event.id);
    let status;
    if(existing && !storedEvidenceMatches(existing,event)) status='conflict';
    else if(latest && version<latestVersion) status='stale';
    else if(latest && version===latestVersion) status=existing && event.id===latest.latest_event_id?'duplicate':'conflict';
    else if(latest&&event.type===BILL_TYPE&&!billRevisionMatches(db.prepare('SELECT * FROM spend_events WHERE id=?').get(latest.latest_event_id),event)) status='conflict';
    else if(existing) status='conflict'; // inconsistent source version index; fail closed
    else {
      insertEvent(db,event);
      insertFacts(db,factsFromEvent(event));
      insertAllocationFacts(db,allocationFactsFromEvent(event));
      setLatestVersion(db,event);
      status='accepted';
    }
    db.exec('COMMIT');
    return {status,latestVersion:status==='accepted'?version:latestVersion};
  } catch(error) {
    db.exec('ROLLBACK');
    throw error;
  }
}
module.exports = { validateEvent, ingestEvent };
