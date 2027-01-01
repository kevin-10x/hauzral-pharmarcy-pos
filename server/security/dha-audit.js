const ZERO='0'.repeat(64),HEX=/^[0-9a-f]{64}$/,LOCAL_ID=/^(?:[1-9][0-9]{0,14}|[a-f0-9-]{36}|hp-retail-[a-f0-9]{32})$/;
const ROLES=new Set(['admin','manager','pharmacist','cashier']);
const ROOTS=new Set(['auth','employees','medicines','inventory','pos','prescriptions','customers','suppliers','reports','settings','retail','ai','notifications','dha']);
const ACTIONS=new Set(['account.login','account.logout','account.lock','account.unlock','account.register','account.update','cash.sale','rx.register','rx.dispense','rx.cancel','inventory.receive','inventory.adjust','inventory.abandon','retail.reserve','retail.initialized','retail.uncertain','retail.acknowledge','retail.verify_slot','retail.settle','retail.review','retail.release',...['erx-dispense','idsr-immediate','idsr-weekly'].flatMap(s=>['complete-fixture','missing-prerequisite'].map(v=>'dha.exercise.'+s+'.'+v))]);
const enc=new TextEncoder();
const hex=b=>Array.from(new Uint8Array(b),n=>n.toString(16).padStart(2,'0')).join('');
const prep=(db,sql,args=[])=>args.length?db.prepare(sql).bind(...args):db.prepare(sql);
const fields=['seq','installation_id','event_id','request_id','at_utc','actor_kind','actor_id','actor_role','action','phase','outcome','http_status','target_kind','target_digest','record_digests','prev_digest'];
const canonical=e=>JSON.stringify(['dha-audit-hmac-sha256-v1',...fields.map(k=>e[k]??null)]);
const row=(db,sql,p=[])=>prep(db,sql,p).first();
const rows=async(db,sql,p=[])=>(await prep(db,sql,p).all()).results;
export async function createAudit(c,env){
 if(!c||env?.PHARMACY_DHA_MODE!=='required-v1')return null;
 const key=env.PHARMACY_AUDIT_KEY;
 if(typeof key!=='string'||!HEX.test(key)||key===c.secret||/^(.)\1{63}$/.test(key))throw Error('audit_configuration_invalid');
 const signingKey=await crypto.subtle.importKey('raw',enc.encode(key),{name:'HMAC',hash:'SHA-256'},false,['sign']);
 return {db:c.db,installation:c.id,signingKey,requestId:crypto.randomUUID(),actor:{kind:'anonymous',id:null,role:'anonymous'},route:{kind:'unknown',method:'OTHER',operation:'unknown',target:null}};
}
const sign=async(a,input)=>hex(await crypto.subtle.sign('HMAC',a.signingKey,enc.encode(input)));
export const auditDigest=async(a,kind,id)=>sign(a,JSON.stringify(['dha-audit-target-v1',a.installation,kind,String(id)]));
export const auditSetActor=(a,s,kind='anonymous')=>{if(a)a.actor=s&&Number.isSafeInteger(s.id)&&ROLES.has(s.role)?{kind:'staff',id:s.id,role:s.role}:{kind:kind==='service'?'service':'anonymous',id:null,role:kind==='service'?'payment-notification-unverified':'anonymous'};};
export function auditVerifiedPaymentNotification(a){if(a)a.actor={kind:'service',id:null,role:'payment-signature-verified'};}
export function auditRoute(a,key,rest,method){
 if(!a)return;
 const kind=ROOTS.has(key)?key:'unknown';
 const op=new Set(['login','logout','lock','unlock','register','users','me','forgot-password','config','sale','receipt','stock-in','adjust','quick-reorder','abandon','catalog','branches','capability','quote','dispense','close','options','current','status','verify','ack','release','webhook','reconciliation','sales','dashboard','profit','today-summary','till-reconciliation','export','sales-report','inventory-report','profit-report','purchase-recommendations','cash-summary','categories','adjustable-batches','readiness','checkpoint','audit','exercise','insurance']);
 const checked=rest.slice(0,4).filter(x=>op.has(x));
 // Never store unvalidated route strings, search, query text, request body, patient names, phone or diagnoses.
 const id=rest.slice(0,4).find(x=>LOCAL_ID.test(x));
 a.route={kind,method:['GET','POST','PUT','DELETE','HEAD'].includes(method)?method:'OTHER',operation:checked.join('.')||(!rest.length?'root':id?'detail':'other'),target:id||null};
}
export async function auditHead(a){
 const h=await row(a.db,'SELECT * FROM pharmacy_dha_audit_events ORDER BY seq DESC LIMIT 1');
 if(!h)return {seq:0,digest:ZERO};
 if(!Number.isSafeInteger(h.seq)||h.seq<1||h.installation_id!==a.installation||!HEX.test(h.digest)||await sign(a,canonical(h))!==h.digest)throw Error('audit_head_invalid');
 const previous=h.seq===1?null:await row(a.db,'SELECT digest FROM pharmacy_dha_audit_events WHERE seq=?',[h.seq-1]);
 if(h.prev_digest!==(previous?.digest??ZERO)||(h.seq>1&&!previous))throw Error('audit_head_link_invalid');
 return {seq:h.seq,digest:h.digest};
}
export async function auditVerifyPage(a,events,previous={seq:0,digest:ZERO}){
 let anchor=previous;
 for(const e of events){
  if(e.installation_id!==a.installation||e.seq!==anchor.seq+1||e.prev_digest!==anchor.digest||await sign(a,canonical(e))!==e.digest)throw Error('audit_integrity_failed');
  anchor={seq:e.seq,digest:e.digest};
 }
 return anchor;
}
async function auditEvent(a,event,head,eventId){
 const actor=event.actor??a.actor;
 const e={seq:head.seq+1,installation_id:a.installation,event_id:eventId,request_id:a.requestId,at_utc:new Date().toISOString(),
  actor_kind:actor.kind,actor_id:actor.id,actor_role:actor.role,action:event.action,phase:event.phase,outcome:event.outcome,http_status:event.status??null,
  target_kind:event.kind??a.route.kind,target_digest:event.target!=null?await auditDigest(a,event.kind??a.route.kind,event.target):null,
  record_digests:JSON.stringify(event.records??[]),prev_digest:head.digest};
 e.digest=await sign(a,canonical(e));return e;
}
async function appendBatch(a,ops,event){
 const eventId=crypto.randomUUID();
 for(let tries=0;tries<5;tries++){
  const e=await auditEvent(a,event,await auditHead(a),eventId);
  const columns=[...fields,'digest'];
  const insertion=prep(a.db,'INSERT INTO pharmacy_dha_audit_events('+columns.join(',')+') VALUES('+columns.map(()=>'?').join(',')+')',columns.map(k=>e[k]));
  try{const result=await a.db.batch([...ops,insertion]);return result.slice(0,ops.length);}
  catch(err){
   // Only retry an explicitly rolled-back sequence conflict; never retry an uncertain business commit.
   if(!String(err?.message??err).includes('audit_chain_changed')||tries===4)throw err;
  }
 }
 throw Error('audit_append_unavailable');
}
export async function auditedBatch(c,action,kind,target,ops,actor){
 const a=c.audit;
 if(!a)throw Error('required_audit_unavailable');
 if(!ACTIONS.has(action))throw Error('audit_action_invalid');
 return appendBatch(a,ops,{action,phase:'mutation',outcome:'committed',kind,target:LOCAL_ID.test(String(target??''))?target:null,actor});
}
export async function auditedWrite(c,action,kind,target,stmt,actor){
 const results=await auditedBatch(c,action,kind,target,[stmt],actor);return results[0];
}
export async function auditAttempt(a,{loginIdentifier=null}={}){
 if(!a)return;
 const r=a.route;
 return appendBatch(a,[],{action:`${r.method.toLowerCase()}.${r.kind}.${r.operation}`,phase:'attempt',outcome:'attempted',target:r.target,
  // The unverified supplied username is neither recorded nor represented as an authenticated user.
  records:typeof loginIdentifier==='string'&&loginIdentifier.length<=80?[await auditDigest(a,'submitted-login-identifier',loginIdentifier.trim().toLowerCase())]:[]});
}
async function readRecordDigests(a,response){
 const r=a.route;
 if(response.status<200||response.status>=300||!['customers','prescriptions','employees','pos','retail'].includes(r.kind))return [];
 if(r.method==='GET'&&!['customers','prescriptions'].includes(r.kind))return [];
 if(r.method!=='GET'&&!['prescriptions','employees','pos','retail'].includes(r.kind))return [];
 // For protected patient/prescription JSON responses only. Never store body contents, names, diagnosis or raw identifiers.
 const b=await response.clone().json();
 const collection=r.kind==='customers'?b?.customers:b?.prescriptions;
 const found=new Set();
 const add=(kind,id)=>{if(Number.isSafeInteger(id)&&id>0)found.add(kind+':'+id)};
 if(Array.isArray(collection)){if(collection.length>200)throw Error('audit_read_page_too_large');for(const x of collection)add(r.kind,x?.id);}
 else{
  add(r.kind,b?.id);
  if(r.kind==='prescriptions'&&b?.prescription){add('prescriptions',b.prescription.id);add('pos',b.receipt?.sale_id);}
  if(r.kind==='retail'&&b?.receipt)add('pos',b.receipt.id);
  if(r.kind==='customers'&&Array.isArray(b?.prescriptions)){if(b.prescriptions.length>200)throw Error('audit_read_page_too_large');for(const x of b.prescriptions)add('prescriptions',x?.id);}
 }
 return (await Promise.all([...found].sort().map(x=>{const [kind,id]=x.split(':');return auditDigest(a,kind,id);}))).sort();
}
export async function auditOutcome(a,response){
 if(!a)return response;
 // Requests carrying patient records may not release a successful response until the audit commit completes.
 const r=a.route;
 await appendBatch(a,[],{action:`${r.method.toLowerCase()}.${r.kind}.${r.operation}`,phase:'outcome',
  outcome:response.status<400?'success':[401,403,423,429].includes(response.status)?'denied':'failure',status:response.status,target:r.target,records:await readRecordDigests(a,response)});
 return response;
}
export async function auditCheckpoint(a){
 const h=await auditHead(a);
 const created=new Date().toISOString();
 return {installation_id:a.installation,algorithm:'hmac-sha256-v1',seq:h.seq,digest:h.digest,created_at:created,
  signature:await sign(a,JSON.stringify(['dha-audit-checkpoint-v1',a.installation,h.seq,h.digest,created]))};
}
export async function auditVerifyCheckpoint(a,checkpoint){
 if(!checkpoint||checkpoint.installation_id!==a.installation||checkpoint.algorithm!=='hmac-sha256-v1'||!Number.isSafeInteger(checkpoint.seq)||checkpoint.seq<0||!HEX.test(checkpoint.digest)||typeof checkpoint.created_at!=='string'||!HEX.test(checkpoint.signature))throw Error('audit_checkpoint_invalid');
 const expected=await sign(a,JSON.stringify(['dha-audit-checkpoint-v1',a.installation,checkpoint.seq,checkpoint.digest,checkpoint.created_at]));
 if(expected!==checkpoint.signature)throw Error('audit_checkpoint_signature_invalid');
 return {seq:checkpoint.seq,digest:checkpoint.digest};
}
export async function auditPage(a,after,through,limit){
 if(!Number.isSafeInteger(after)||after<0||!Number.isSafeInteger(through)||through<after||!Number.isSafeInteger(limit)||limit<1||limit>100)throw Error('audit_page_invalid');
 const head=await auditHead(a);if(through>head.seq)throw Error('audit_page_invalid');
 const before=after===0?{seq:0,digest:ZERO}:await row(a.db,'SELECT seq,digest FROM pharmacy_dha_audit_events WHERE seq=?',[after]);
 if(!before)throw Error('audit_integrity_failed');
 const events=await rows(a.db,'SELECT * FROM pharmacy_dha_audit_events WHERE seq>? AND seq<=? ORDER BY seq LIMIT ?',[after,through,limit]);
 const anchor=await auditVerifyPage(a,events,before);
 if(anchor.seq!==Math.min(through,after+limit))throw Error('audit_integrity_failed');
 return {events,previous:before,next:anchor,through};
}
