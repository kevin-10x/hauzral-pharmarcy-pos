import test from 'node:test';
import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import {randomBytes,randomUUID} from 'node:crypto';
import {readFileSync} from 'node:fs';
import {schemaStatements} from '../server/database/schema.js';
import {adapter} from '../server/security/sqlite-adapter.js';
import {hashPassword} from '../server/security/password.js';
import {createAudit,auditVerifyPage,auditVerifyCheckpoint,auditDigest} from '../server/security/dha-audit.js';
import worker from '../server/worker.js';
const pass='synthetic-audit-fixture-long-password';
const hash=await hashPassword(pass);
const migrations=['0001_secure_installation','0002_clinical','0003_inventory','0004_payments','0005_query_indexes','0006_dha_audit'];
const make=()=>{
 const sql=new DatabaseSync(':memory:');sql.exec('PRAGMA foreign_keys=ON');
 for(const s of schemaStatements)sql.exec(s);
 for(const m of migrations)sql.exec(readFileSync(new URL('../migrations/'+m+'.sql',import.meta.url),'utf8'));
 const id='dha-test-installation';
 sql.prepare('INSERT INTO pharmacy_installation(singleton,installation_id,schema_version,enabled) VALUES(1,?,1,1)').run(id);
 for(const [i,username,role] of [[1,'fictional-owner','admin'],[2,'fictional-cashier','cashier'],[3,'fictional-pharmacist','pharmacist']]){
  sql.prepare('INSERT INTO users(id,username,password,full_name,role,is_active) VALUES(?,?,?,?,?,1)').run(i,username,hash,'Synthetic staff '+role,role);
  sql.prepare('INSERT INTO pharmacy_staff_access(user_id,installation_id,enabled,enrolled_at) VALUES(?,?,1,1)').run(i,id);
 }
 sql.exec(`INSERT INTO pharmacy_clinical_staff(user_id,license_number,verified_until,enabled) VALUES(3,'FIXTURE-LICENSE','2099-12-31',1);
 INSERT INTO customers(id,name,medical_notes,allergies) VALUES(1,'Secret Fixture Patient','PRIVATE-SYNTHETIC-NOTE','PRIVATE-SYNTHETIC-ALLERGY');
 INSERT INTO branches(id,name,is_active) VALUES(1,'Example branch',1);
 INSERT INTO suppliers(id,name,is_active) VALUES(1,'Example supplier',1);
 INSERT INTO medicines(id,brand_name,generic_name,default_selling_price,purchase_price,vat_rate,prescription_required,controlled_drug,is_active) VALUES(1,'Synthetic OTC','Synthetic',70,20,0,0,0,1),(2,'Synthetic RX','Synthetic',10,2,0,1,0,1);
 INSERT INTO batches(id,medicine_id,batch_number,quantity,initial_quantity,purchase_price,selling_price,expiry_date,supplier_id,branch_id,status) VALUES(1,1,'SYNTHETIC-OTC',5,5,20,70,'2099-01-01',1,1,'active'),(2,2,'SYNTHETIC-RX',5,5,2,10,'2099-01-01',1,1,'active');`);
 const env={DB:adapter(sql),PHARMACY_MODE:'single-pharmacy-v1',PHARMACY_DHA_MODE:'required-v1',PHARMACY_SECURITY_KEY:randomBytes(32).toString('hex'),PHARMACY_AUDIT_KEY:randomBytes(32).toString('hex'),PHARMACY_INSTALLATION_ID:id,PHARMACY_CLINICAL_MODE:'pharmacist-verified-v1',PHARMACY_DHA_SANDBOX_EXERCISES:'true'};
 const request=(path,{method='GET',token,body,environment=env,protocol='https'}={})=>worker.fetch(new Request(protocol+'://dha-fixture.test/api'+path,{method,headers:{'Content-Type':'application/json',...(token?{Authorization:'Bearer '+token}:{})},...(body===undefined?{}:{body:JSON.stringify(body)})}),environment);
 const login=async(username)=>{const r=await request('/auth/login',{method:'POST',body:{username,password:pass}});const b=await r.json();assert.equal(r.status,200,JSON.stringify(b));return b.token};
 const events=()=>sql.prepare('SELECT * FROM pharmacy_dha_audit_events ORDER BY seq').all();
 const n=t=>sql.prepare('SELECT COUNT(*) n FROM '+t).get().n;
 return {sql,id,env,request,login,events,n,close:()=>sql.close()};
};
const cash=()=>({client_request_id:randomUUID(),items:[{medicine_id:1,quantity:1}],payment_method:'cash',cash_received:true,amount_paid:70,expected_total:70,branch_id:1});
const stock=()=>({client_request_id:randomUUID(),medicine_id:1,branch_id:1,batch_number:'NEW-SAMPLE-LOT',quantity:3,purchase_price:20,selling_price:70,expiry_date:'2099-12-31',supplier_id:1,external_receipt:'SAMPLE-DOC',physical_stock_received:true});
const rx=()=>({client_request_id:randomUUID(),customer_id:1,doctor_name:'Example prescriber',doctor_license:'FIXTURE',source_reference:'Synthetic '+randomUUID(),prescription_date:'2026-12-30',valid_until:'2099-12-31',original_verified:true,status:'active',items:[{medicine_id:2,dosage:'example original',frequency:'example original',duration:'example original',quantity_prescribed:1,quantity_dispensed:0}]});
const mutationFailure=(f,action)=>f.sql.exec("CREATE TRIGGER fixture_block_audit BEFORE INSERT ON pharmacy_dha_audit_events WHEN NEW.phase='mutation' AND NEW.action='"+action+"' BEGIN SELECT RAISE(ABORT,'fixture audit unavailable'); END");
test('DHA mode requires HTTPS, independent key, existing journal migration, no no-audit operational fallback',async()=>{
 const f=make();try{
  const auth={method:'POST',body:{username:'fictional-owner',password:pass}};
  for(const environment of [{...f.env,PHARMACY_DHA_MODE:'locked'},{...f.env,PHARMACY_AUDIT_KEY:''},{...f.env,PHARMACY_AUDIT_KEY:f.env.PHARMACY_SECURITY_KEY}])assert.equal((await f.request('/auth/login',{...auth,environment})).status,503);
  assert.equal((await f.request('/auth/login',{...auth,protocol:'http'})).status,400);
  assert.equal((await f.request('/health')).status,200);
  const locked=await f.request('/health',{environment:{...f.env,PHARMACY_DHA_MODE:'locked'}});assert.equal(locked.status,503);assert.equal((await locked.json()).dha_audit,false);
  f.sql.exec('DROP TABLE pharmacy_dha_audit_events');
  assert.equal((await f.request('/auth/login',auth)).status,503);
  assert.equal(f.n('pharmacy_sessions'),0);
 }finally{f.close();}
});
test('attempt and outcome log all processed login attempts, protected record reads, denied access; minimize body/query data and use keyed subject digests',async()=>{
 const f=make();try{
  const invalid=await f.request('/auth/login',{method:'POST',body:{username:'wrong-private-username',password:'wrong-private-password'}});assert.equal(invalid.status,401);
  const malformed=await f.request('/auth/login',{method:'POST',body:{username:123,password:'malformed-secret'}});assert.equal(malformed.status,401);
  const pharm=await f.login('fictional-pharmacist'),cashier=await f.login('fictional-cashier');
  assert.equal((await f.request('/customers/1',{token:cashier})).status,403);
  assert.equal((await f.request('/customers/1',{token:'hp1.'+'0'.repeat(64)})).status,401);
  const read=await f.request('/customers?search=Secret%20Fixture%20Patient',{token:pharm});assert.equal(read.status,200);const list=await read.json();assert.equal(list.customers.length,1);assert.equal(list.customers[0].has_allergy_alert,true);assert.doesNotMatch(JSON.stringify(list),/PRIVATE-SYNTHETIC|medical_notes|insurance_number|date_of_birth|address/);
  assert.equal((await f.request('/customers/1',{token:pharm})).status,200);
  const es=f.events(),serialized=JSON.stringify(es);
  assert.doesNotMatch(serialized,/Secret Fixture Patient|PRIVATE-SYNTHETIC|wrong-private|malformed-secret|fictional-pharmacist|hp1\./);
  assert(es.some(e=>e.action==='post.auth.login'&&e.phase==='outcome'&&e.http_status===401&&e.actor_kind==='anonymous'));
  assert(es.some(e=>e.action==='account.login'&&e.phase==='mutation'&&e.actor_id===3));
  assert(es.some(e=>e.action==='get.customers.detail'&&e.phase==='outcome'&&e.http_status===403&&e.actor_id===2));
  assert(es.some(e=>e.action==='get.customers.detail'&&e.phase==='outcome'&&e.http_status===401&&e.actor_kind==='anonymous'));
  const a=await createAudit({id:f.id,db:f.env.DB,secret:f.env.PHARMACY_SECURITY_KEY},f.env);
  const target=await auditDigest(a,'customers',1);
  assert(es.some(e=>e.action==='get.customers.detail'&&e.phase==='outcome'&&e.target_digest===target&&e.actor_id===3));
  assert(es.some(e=>e.action==='get.customers.root'&&e.phase==='outcome'&&JSON.parse(e.record_digests).includes(target)));
  assert.equal((await auditVerifyPage(a,es)).seq,es.length);
 }finally{f.close();}
});
test('outcome journal failure suppresses protected response even after authorized SQL read; audit append failure rolls back every business mutation',async()=>{
 const f=make();try{
  const pharm=await f.login('fictional-pharmacist'),owner=await f.login('fictional-owner'),cashier=await f.login('fictional-cashier');
  f.sql.exec("CREATE TRIGGER fixture_block_read BEFORE INSERT ON pharmacy_dha_audit_events WHEN NEW.phase='outcome' AND NEW.action='get.customers.detail' BEGIN SELECT RAISE(ABORT,'fixture read audit failure'); END");
  const bad=await f.request('/customers/1',{token:pharm});assert.equal(bad.status,503);assert.doesNotMatch(await bad.text(),/PRIVATE-SYNTHETIC|Secret Fixture/);
  f.sql.exec('DROP TRIGGER fixture_block_read');
  for(const [action,path,token,body,table] of [['cash.sale','/pos/sale',cashier,cash(),'sales'],['inventory.receive','/inventory/stock-in',owner,stock(),'pharmacy_inventory_operations'],['rx.register','/prescriptions',pharm,rx(),'pharmacy_rx_registry']]){
   mutationFailure(f,action);
   const r=await f.request(path,{method:'POST',token,body});assert.ok([409,503].includes(r.status));assert.equal(f.n(table),0);
   f.sql.exec('DROP TRIGGER fixture_block_audit');
  }
  assert.equal(f.n('payments'),0);assert.equal(f.sql.prepare('SELECT quantity FROM batches WHERE id=1').get().quantity,5);
  const original=await f.request('/prescriptions',{method:'POST',token:pharm,body:rx()});assert.equal(original.status,201);const prescription=await original.json();
  const body={branch_id:1,items:[{id:prescription.items[0].id,quantity:1,expected_dispensed:0}]};
  const quote=await (await f.request('/prescriptions/'+prescription.id+'/quote',{method:'POST',token:pharm,body})).json();
  mutationFailure(f,'rx.dispense');
  const r=await f.request('/prescriptions/'+prescription.id+'/dispense',{method:'POST',token:pharm,body:{...body,client_request_id:randomUUID(),quote_token:quote.quote_token,expected_total:quote.total_amount,amount_paid:quote.total_amount,payment_method:'cash',cash_received:true,clinically_reviewed:true,batch_verified:true}});
  assert.equal(r.status,409);assert.equal(f.n('pharmacy_rx_dispenses'),0);assert.equal(f.n('sales'),0);assert.equal(f.n('payments'),0);assert.equal(f.sql.prepare('SELECT quantity FROM batches WHERE id=2').get().quantity,5);
 }finally{f.close();}
});
test('append-only triggers, keyed integrity, wrong key, checkpoint truncation and privileged historical edit detection',async()=>{
 const f=make();try{
  const owner=await f.login('fictional-owner'),cashier=await f.login('fictional-cashier');
  assert.equal((await f.request('/pos/sale',{method:'POST',token:cashier,body:cash()})).status,201);
  assert(f.events().some(e=>e.action==='cash.sale'&&e.phase==='mutation'&&e.outcome==='committed'));
  assert.throws(()=>f.sql.exec("UPDATE pharmacy_dha_audit_events SET outcome='failure' WHERE seq=1"),/audit_append_only/);
  assert.throws(()=>f.sql.exec("DELETE FROM pharmacy_dha_audit_events WHERE seq=1"),/audit_append_only/);
  assert.throws(()=>f.sql.exec("INSERT OR REPLACE INTO pharmacy_dha_audit_events SELECT * FROM pharmacy_dha_audit_events WHERE seq=1"),/audit_chain_changed/);
  const r=await f.request('/dha/checkpoint',{token:owner});assert.equal(r.status,200);const cp=await r.json();
  const denied=await f.request('/dha/audit?after=0&through='+cp.seq,{token:cashier});assert.equal(denied.status,403);
  const ex=await f.request('/dha/audit?after=0&through='+cp.seq,{token:owner});assert.equal(ex.status,200);const exportPage=await ex.json();
  const a=await createAudit({id:f.id,db:f.env.DB,secret:f.env.PHARMACY_SECURITY_KEY},f.env);
  assert.deepEqual(await auditVerifyCheckpoint(a,cp),{seq:cp.seq,digest:cp.digest});
  assert.deepEqual(await auditVerifyPage(a,exportPage.events),{seq:cp.seq,digest:cp.digest});
  const truncated=await auditVerifyPage(a,exportPage.events.slice(0,-1));assert.notEqual(truncated.seq,cp.seq);
  await assert.rejects(()=>auditVerifyCheckpoint(a,{...cp,digest:'1'.repeat(64)}));
  assert.equal((await f.request('/customers/1',{token:owner,environment:{...f.env,PHARMACY_AUDIT_KEY:randomBytes(32).toString('hex')}})).status,503);
  // Privileged DB operator dropping a trigger is outside local tamper prevention; full verification detects changed historical rows.
  f.sql.exec("DROP TRIGGER pharmacy_dha_audit_update; UPDATE pharmacy_dha_audit_events SET outcome='failure' WHERE seq=1");
  assert.equal((await f.request('/dha/audit?after=0&through='+cp.seq,{token:owner})).status,503);
 }finally{f.close();}
});
test('admin-only offline DHA exercises; missing prerequisites block; no patient input, endpoint, network, certification or transport claims',async()=>{
 const f=make(),original=globalThis.fetch;globalThis.fetch=async()=>{throw Error('Unexpected external network attempt')};
 try{
  const owner=await f.login('fictional-owner'),cashier=await f.login('fictional-cashier');
  const info=await (await f.request('/dha/readiness',{token:owner})).json();assert.equal(info.certified,false);assert.equal(info.real_data_release_ready,false);assert.equal(info.hie_transmission_enabled,false);assert.equal(info.idsr_transmission_enabled,false);assert.equal(info.audit_active,true);assert.equal(info.gap_status.length,8);
  assert.equal((await f.request('/dha/exercise',{method:'POST',token:cashier,body:{scenario:'erx-dispense',variant:'complete-fixture'}})).status,403);
  assert.equal((await f.request('/dha/exercise',{method:'POST',token:owner,body:{scenario:'erx-dispense',variant:'complete-fixture',patient:'nope'}})).status,400);
  for(const scenario of ['erx-dispense','idsr-immediate','idsr-weekly'])for(const variant of ['complete-fixture','missing-prerequisite']){
    const r=await f.request('/dha/exercise',{method:'POST',token:owner,body:{scenario,variant}});assert.equal(r.status,200);const b=await r.json();
    assert.equal(b.fixture_only,true);assert.equal(b.transmitted,false);assert.equal(b.external_sandbox_verified,false);assert.equal(b.checklist_complete,variant==='complete-fixture');
    if(scenario==='idsr-weekly')assert.deepEqual(b.local_fixture_metrics,{fixture_unique_events:3,fixture_duplicate_events:1,fixture_human_reviewed_events:2,fixture_waiting_review:1});
    assert(f.events().some(e=>e.action==='dha.exercise.'+scenario+'.'+variant&&e.phase==='mutation'));
  }
  assert.equal((await f.request('/dha/exercise',{method:'POST',token:owner,body:{scenario:'idsr-immediate',variant:'complete-fixture'},environment:{...f.env,PHARMACY_DHA_SANDBOX_EXERCISES:'false'}})).status,503);
  assert.equal((await f.request('/dha/submit',{method:'POST',token:owner,body:{}})).status,503);
 }finally{globalThis.fetch=original;f.close();}
});
