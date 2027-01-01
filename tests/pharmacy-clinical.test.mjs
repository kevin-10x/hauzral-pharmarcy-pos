import test from 'node:test';
import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import {readFileSync} from 'node:fs';
import {randomBytes,randomUUID} from 'node:crypto';
import {hashPassword} from '../server/security/password.js';
import {schemaStatements} from '../server/database/schema.js';
import {adapter} from '../server/security/sqlite-adapter.js';
import worker from '../server/worker.js';
const password='synthetic-verified-staff-secret';
const hash=await hashPassword(password);
function fixture(){
  const sql=new DatabaseSync(':memory:');sql.exec('PRAGMA foreign_keys=ON');
  for(const s of schemaStatements)sql.exec(s);
  for(const n of ['0001_secure_installation','0002_clinical','0003_inventory','0004_payments','0005_query_indexes','0006_dha_audit'])sql.exec(readFileSync(new URL('../migrations/'+n+'.sql',import.meta.url),'utf8'));
  sql.exec("INSERT INTO pharmacy_installation(singleton,installation_id,schema_version,enabled) VALUES(1,'clinical-test',1,1)");
  for(const [id,user,role] of [[1,'pharm-test','pharmacist'],[2,'owner-test','admin'],[3,'cash-test','cashier'],[4,'other-pharm','pharmacist']]){
    sql.prepare('INSERT INTO users(id,username,password,full_name,role,is_active) VALUES(?,?,?,?,?,1)').run(id,user,hash,'Sample '+role,role);
    sql.prepare("INSERT INTO pharmacy_staff_access(user_id,installation_id,enabled,enrolled_at) VALUES(?,'clinical-test',1,1)").run(id);
  }
  sql.exec(`INSERT INTO pharmacy_clinical_staff(user_id,license_number,verified_until,enabled) VALUES(1,'SYNTHETIC-LIC','2099-12-31',1);
    INSERT INTO branches(id,name,is_active) VALUES(1,'Sample branch',1),(2,'Sample branch 2',1);
    INSERT INTO customers(id,name,allergies) VALUES(1,'Synthetic Patient','Fictional warning');
    INSERT INTO medicines(id,brand_name,generic_name,default_selling_price,purchase_price,vat_rate,prescription_required,controlled_drug,is_active)
      VALUES(1,'Synthetic Prescription Packet','Synthetic',10,2,16,1,0,1),(2,'Synthetic Controlled Packet','Synthetic',10,2,0,1,1,1),(3,'Synthetic Other Packet','Synthetic',10,2,0,1,0,1);
    INSERT INTO batches(id,medicine_id,batch_number,quantity,initial_quantity,purchase_price,selling_price,expiry_date,branch_id,status)
      VALUES(1,1,'SYN-EARLIEST',2,2,2,10,'2098-01-01',1,'active'),(2,1,'SYN-LATER',5,5,2,12,'2099-12-31',1,'active'),
       (3,1,'SYN-EXPIRED',25,25,2,3,'2000-01-01',1,'active'),(4,1,'OTHER-BRANCH',8,8,2,8,'2099-12-31',2,'active'),(5,3,'OTHER-MED',1,1,2,10,'2099-12-31',1,'active');
    INSERT INTO prescriptions(id,customer_id,doctor_name,prescription_date,status) VALUES(999,1,'Old fixture','2020-01-01','active');
    INSERT INTO prescription_items(prescription_id,medicine_id,quantity_prescribed,quantity_dispensed) VALUES(999,1,10,0);
  `);
  const env={DB:adapter(sql),PHARMACY_MODE:'single-pharmacy-v1',PHARMACY_DHA_MODE:'required-v1',PHARMACY_AUDIT_KEY:randomBytes(32).toString('hex'),PHARMACY_INSTALLATION_ID:'clinical-test',PHARMACY_SECURITY_KEY:randomBytes(32).toString('hex'),DEMO_MODE:'false',PHARMACY_CLINICAL_MODE:'pharmacist-verified-v1'};
  const req=(u,{method='GET',body,token,environment=env}={})=>worker.fetch(new Request('https://clinical.test/api'+u,{method,headers:{'Content-Type':'application/json',origin:'https://clinical.test',...(token?{Authorization:'Bearer '+token}:{})},...(body===undefined?{}:{body:JSON.stringify(body)})}),environment);
  const login=async username=>{const r=await req('/auth/login',{method:'POST',body:{username,password}});assert.equal(r.status,200);return (await r.json()).token};
  return {sql,env,req,login,close:()=>sql.close()};
}
const n=(f,t)=>f.sql.prepare('SELECT COUNT(*) n FROM '+t).get().n;
const quantity=(f,id)=>f.sql.prepare('SELECT quantity FROM batches WHERE id=?').get(id).quantity;
const registerBody=(e={})=>({client_request_id:randomUUID(),customer_id:1,doctor_name:'Synthetic prescriber',doctor_license:'Sample license',source_reference:'Original '+randomUUID(),prescription_date:'2026-12-30',valid_until:'2099-12-31',original_verified:true,status:'active',items:[{medicine_id:1,dosage:'as original',frequency:'as original',duration:'as original',quantity_prescribed:5,quantity_dispensed:0}],...e});
async function register(f,token,body=registerBody()){
 const r=await f.req('/prescriptions',{method:'POST',token,body});const b=await r.json();assert.equal(r.status,201,JSON.stringify(b));return b;
}
async function quote(f,token,rx,q,expected=0){
 const body={branch_id:1,items:[{id:rx.items[0].id,quantity:q,expected_dispensed:expected}]};
 const r=await f.req('/prescriptions/'+rx.id+'/quote',{method:'POST',body,token});const val=await r.json();assert.equal(r.status,200,JSON.stringify(val));return {...body,quote_token:val.quote_token,expected_total:val.total_amount,amount_paid:val.total_amount,client_request_id:randomUUID(),payment_method:'cash',cash_received:true,batch_verified:true,clinically_reviewed:true,quote:val};
}
test('role and verified clinical enrollment required, legacy locked, controlled drugs and free mutation rejected',async()=>{
 const f=fixture();try{
  const p=await f.login('pharm-test'),admin=await f.login('owner-test'),cash=await f.login('cash-test'),unverified=await f.login('other-pharm');
  for(const token of [admin,cash,unverified])assert.notEqual((await f.req('/prescriptions',{method:'POST',token,body:registerBody()})).status,201);
  assert.equal((await f.req('/prescriptions',{method:'POST',token:p,body:registerBody(),environment:{...f.env,PHARMACY_CLINICAL_MODE:'locked'}})).status,503);
  assert.equal((await f.req('/prescriptions',{method:'POST',token:p,body:registerBody({items:[{medicine_id:2,quantity_prescribed:1,dosage:'x',frequency:'x',duration:'x'}]})})).status,409);
  assert.equal((await f.req('/prescriptions',{method:'POST',token:p,body:registerBody({original_verified:false})})).status,400);
  assert.equal((await f.req('/prescriptions/999/quote',{method:'POST',token:p,body:{branch_id:1,items:[{id:1,quantity:1,expected_dispensed:0}]}})).status,409);
  assert.equal((await f.req('/prescriptions/999',{method:'PUT',token:p,body:{status:'dispensed'}})).status,405);
  assert.equal((await f.req('/prescriptions/999',{method:'DELETE',token:p})).status,405);
  assert.equal(n(f,'pharmacy_rx_registry'),0);assert.equal(quantity(f,1),2);
 }finally{f.close()}
});
test('verified original registration and single source reference; idempotent retry does not create duplicates',async()=>{
 const f=fixture();try{
  const token=await f.login('pharm-test'),body=registerBody(),rx=await register(f,token,body);
  assert.equal(rx.clinical_verified,true);assert.equal(rx.items[0].quantity_dispensed,0);
  let r=await f.req('/prescriptions',{method:'POST',token,body});assert.equal(r.status,200);assert.equal((await r.json()).id,rx.id);
  assert.equal((await f.req('/prescriptions',{method:'POST',token,body:{...body,client_request_id:randomUUID()}})).status,409);
  assert.equal(n(f,'pharmacy_rx_registry'),1);
  r=await f.req('/prescriptions/'+rx.id,{token});assert.equal((await r.json()).clinical_verified,true);
 }finally{f.close()}
});
test('exact FEFO quote then clinical/cash commit decrements batches, preserves expired/other branch, partial and full, cash report privacy, replay',async()=>{
 const f=fixture();try{
  const token=await f.login('pharm-test'),rx=await register(f,token),body=await quote(f,token,rx,3);
  assert.equal(body.quote.lines.length,2);assert.equal(body.quote.lines[0].batch_number,'SYN-EARLIEST');assert.equal(body.expected_total,37.12);
  let r=await f.req('/prescriptions/'+rx.id+'/dispense',{method:'POST',token,body:{...body,clinically_reviewed:false}});assert.equal(r.status,400);
  r=await f.req('/prescriptions/'+rx.id+'/dispense',{method:'POST',token,body});const result=await r.json();assert.equal(r.status,201,JSON.stringify(result));assert.equal(result.prescription.status,'partial');assert.equal(result.prescription.items[0].quantity_dispensed,3);
  assert.equal(quantity(f,1),0);assert.equal(quantity(f,2),4);assert.equal(quantity(f,3),25);assert.equal(quantity(f,4),8);
  assert.equal(n(f,'payments'),1);assert.equal(n(f,'inventory_adjustments'),2);assert.equal(n(f,'pharmacy_rx_claims'),2);
  const linked=f.sql.prepare('SELECT customer_id,prescription_id,total_amount FROM sales').get();assert.equal(linked.customer_id,null);assert.equal(linked.prescription_id,null);assert.equal(linked.total_amount,37.12);
  r=await f.req('/prescriptions/'+rx.id+'/dispense',{method:'POST',token,body});assert.equal(r.status,200);assert.equal((await r.json()).receipt.invoice_number,result.receipt.invoice_number);
  assert.equal(n(f,'payments'),1);
  r=await f.req('/prescriptions/'+rx.id+'/receipt/'+body.client_request_id,{token});assert.equal(r.status,200);
  assert.equal((await f.req('/prescriptions/'+rx.id+'/dispense',{method:'POST',token,body:{...body,amount_paid:38}})).status,409);
  const rest=await quote(f,token,rx,2,3);r=await f.req('/prescriptions/'+rx.id+'/dispense',{method:'POST',token,body:rest});assert.equal(r.status,201);assert.equal((await r.json()).prescription.status,'dispensed');
  assert.equal(quantity(f,2),2);assert.equal(n(f,'payments'),2);
 }finally{f.close()}
});
test('stale quotes, changed stock, expired clinical verification, failure transaction, or competing claims do not over-dispense',async()=>{
 const f=fixture();try{
  const token=await f.login('pharm-test'),rx=await register(f,token),body=await quote(f,token,rx,3);
  f.sql.exec("UPDATE batches SET quantity=1 WHERE id=1");
  assert.equal((await f.req('/prescriptions/'+rx.id+'/dispense',{method:'POST',token,body})).status,409);
  f.sql.exec("UPDATE batches SET quantity=2 WHERE id=1");
  f.sql.exec("CREATE TRIGGER synthetic_fail BEFORE INSERT ON payments BEGIN SELECT RAISE(ABORT,'rollback'); END");
  assert.equal((await f.req('/prescriptions/'+rx.id+'/dispense',{method:'POST',token,body})).status,409);
  assert.equal(n(f,'payments'),0);assert.equal(n(f,'sales'),0);assert.equal(n(f,'pharmacy_cash_intents'),0);assert.equal(n(f,'pharmacy_rx_claims'),0);assert.equal(quantity(f,1),2);assert.equal(quantity(f,2),5);
  f.sql.exec("DROP TRIGGER synthetic_fail");
  const competing={...body,client_request_id:randomUUID()};
  const r=await Promise.all([body,competing].map(b=>f.req('/prescriptions/'+rx.id+'/dispense',{method:'POST',token,body:b})));
  assert.deepEqual(r.map(x=>x.status).sort(),[201,409]);assert.equal(n(f,'payments'),1);assert.equal(quantity(f,1),0);assert.equal(quantity(f,2),4);
  f.sql.exec("UPDATE pharmacy_clinical_staff SET verified_until='2000-01-01' WHERE user_id=1");
  assert.equal((await f.req('/prescriptions/'+rx.id+'/quote',{method:'POST',token,body})).status,503);
 }finally{f.close()}
});
test('cancellation records remaining quantities without returning dispensed stock',async()=>{
 const f=fixture();try{
  const token=await f.login('pharm-test'),rx=await register(f,token),body=await quote(f,token,rx,1);
  assert.equal((await f.req('/prescriptions/'+rx.id+'/dispense',{method:'POST',token,body})).status,201);
  const r=await f.req('/prescriptions/'+rx.id+'/close',{method:'POST',token,body:{reason:'Original discontinued by verified prescriber'}});assert.equal(r.status,200);const b=await r.json();assert.equal(b.status,'cancelled');assert.equal(b.items[0].quantity_dispensed,1);assert.equal(quantity(f,1),1);
  assert.equal(n(f,'pharmacy_rx_closures'),1);
 }finally{f.close()}
});
