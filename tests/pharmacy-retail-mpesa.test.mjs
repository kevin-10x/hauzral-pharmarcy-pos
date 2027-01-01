import test from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { readFileSync } from 'node:fs';
import { randomBytes,randomUUID } from 'node:crypto';
import {hashPassword} from '../server/security/password.js';
import { schemaStatements } from '../server/database/schema.js';
import { adapter } from '../server/security/sqlite-adapter.js';
import worker from '../server/worker.js';
const migration=['0001_secure_installation','0002_clinical','0003_inventory','0004_payments','0005_query_indexes','0006_dha_audit'].map(n=>readFileSync(new URL('../migrations/'+n+'.sql',import.meta.url),'utf8')).join('\n');
const password='synthetic-staff-test-passphrase';
const pHash=await hashPassword(password);
function fixture(id='pharmacy-test'){
  const sql=new DatabaseSync(':memory:');sql.exec('PRAGMA foreign_keys=ON');
  for(const s of schemaStatements)sql.exec(s);
  sql.exec(migration);
  sql.prepare('INSERT INTO pharmacy_installation(singleton,installation_id,schema_version,enabled) VALUES(1,?,1,1)').run(id);
  const add=sql.prepare('INSERT INTO users(id,username,password,full_name,role,is_active) VALUES(?,?,?,?,?,1)');
  for(const [n,user,role] of [[1,'cashier-test','cashier'],[2,'owner-test','admin'],[3,'pharm-test','pharmacist'],[4,'untrusted-legacy','admin'],[5,'manager-test','manager']]){
    add.run(n,user,pHash,'Fictional '+role,role);
    if(n!==4)sql.prepare('INSERT INTO pharmacy_staff_access(user_id,installation_id,enabled,enrolled_at) VALUES(?,?,1,1)').run(n,id);
  }
  sql.exec(`
    INSERT INTO branches(id,name,is_active) VALUES(1,'Fictional branch',1);
    INSERT INTO medicines(id,brand_name,generic_name,default_selling_price,purchase_price,vat_rate,prescription_required,controlled_drug,is_active)
      VALUES(1,'Synthetic packet','Synthetic',70,20,0,0,0,1),(2,'Synthetic Rx','Synthetic',10,2,0,1,0,1);
    INSERT INTO batches(id,medicine_id,batch_number,quantity,initial_quantity,purchase_price,selling_price,expiry_date,branch_id,status)
      VALUES(1,1,'TEST-A',5,5,20,70,'2099-01-01',1,'active'),(2,2,'TEST-RX',5,5,2,10,'2099-01-01',1,'active');
    INSERT INTO customers(id,name,medical_notes,allergies) VALUES(1,'Fictional patient','Synthetic confidential note','Synthetic allergy');
  `);
  const env={DB:adapter(sql),PHARMACY_MODE:'single-pharmacy-v1',PHARMACY_DHA_MODE:'required-v1',PHARMACY_AUDIT_KEY:randomBytes(32).toString('hex'),PHARMACY_INSTALLATION_ID:id,PHARMACY_SECURITY_KEY:randomBytes(32).toString('hex'),DEMO_MODE:'false'};
  function req(path,{method='GET',body,token,origin='https://pharmacy.test',environment=env}={}){
    return worker.fetch(new Request('https://pharmacy.test/api'+path,{method,headers:{origin,'Content-Type':'application/json',...(token?{Authorization:'Bearer '+token}:{})},...(body===undefined?{}:{body:JSON.stringify(body)})}),environment);
  }
  async function login(username,envOverride=env){const r=await req('/auth/login',{method:'POST',body:{username,password},environment:envOverride});assert.equal(r.status,200);return (await r.json()).token;}
  return {sql,env,req,login,close:()=>sql.close()};
}
const cash=(o={})=>({client_request_id:randomUUID(),items:[{medicine_id:1,quantity:1}],payment_method:'cash',cash_received:true,amount_paid:70,expected_total:70,branch_id:1,discount:0,discount_type:'amount',...o});
const n=(db,table)=>db.prepare('SELECT COUNT(*) n FROM '+table).get().n;
test('no configuration or token = fail closed, no database queries or writes; no anonymous clinical records',async()=>{
  const f=fixture();try{
    const toxic={prepare(){throw Error('Must not access DB')},batch(){throw Error('Must not access DB')}};
    const {req,env}=f;
    assert.equal((await req('/customers',{environment:{...env,DB:toxic}})).status,401);
    assert.equal((await req('/prescriptions',{environment:{...env,DB:toxic}})).status,401);
    assert.equal((await req('/auth/register',{method:'POST',body:{username:'x'},environment:{...env,DB:toxic}})).status,401);
    assert.equal((await req('/auth/login',{method:'POST',body:{username:'cashier-test',password},environment:{...env,PHARMACY_MODE:'locked',DB:toxic}})).status,503);
    assert.equal((await req('/auth/login',{method:'POST',body:{username:'cashier-test',password},environment:{...env,PHARMACY_INSTALLATION_ID:'wrong-id'}})).status,503);
    assert.equal(n(f.sql,'pharmacy_sessions'),0);assert.equal(n(f.sql,'pharmacy_security_audit'),0);
  }finally{f.close()}
});
test('legacy default staff cannot sign in without enrollment; sessions bind to one DB and require fresh role/active checks',async()=>{
  const a=fixture(),b=fixture('other-pharmacy');
  try{
    const old=await a.req('/auth/login',{method:'POST',body:{username:'untrusted-legacy',password}});
    assert.equal(old.status,401);assert.equal(n(a.sql,'pharmacy_sessions'),0);
    const t=await a.login('cashier-test');
    assert.match(t,/^hp1\.[a-f0-9]{64}$/);assert.doesNotMatch(JSON.stringify(a.sql.prepare('SELECT * FROM pharmacy_sessions').all()),new RegExp(t.replace('.','\\.')));
    assert.equal((await b.req('/medicines',{token:t})).status,401);
    assert.equal((await a.req('/customers',{token:t})).status,403);
    assert.equal((await a.req('/prescriptions',{token:t})).status,403);
    assert.equal((await a.req('/reports/dashboard',{token:t})).status,403);
    assert.equal((await a.req('/auth/users',{token:t})).status,403);
    assert.equal((await a.req('/medicines',{token:t,origin:'https://evil.invalid'})).status,403);
    assert.equal((await a.req('/medicines',{token:'hp1.'+'0'.repeat(64)})).status,401);
    assert.equal((await a.req('/medicines/categories',{token:t})).status,200);
    a.sql.prepare('UPDATE users SET is_active=0 WHERE id=1').run();
    assert.equal((await a.req('/medicines',{token:t})).status,401);
  }finally{a.close();b.close()}
});
test('authenticated administration provisions only enrolled staff, role changes and lock revoke/deny',async()=>{
  const f=fixture();try{
    const admin=await f.login('owner-test'),staff=await f.login('cashier-test');
    const create={username:'new-staff',full_name:'Synthetic staff',role:'cashier',password:'another-synthetic-long-password'};
    assert.equal((await f.req('/employees',{method:'POST',token:staff,body:create})).status,403);
    assert.equal((await f.req('/employees',{method:'POST',token:admin,body:{...create,password:'short'}})).status,400);
    assert.equal((await f.req('/employees',{method:'POST',token:admin,body:create})).status,201);
    assert.equal(n(f.sql,'pharmacy_staff_access'),5);
    assert.equal((await f.req('/auth/lock',{method:'POST',token:staff,body:{}})).status,200);
    assert.equal((await f.req('/medicines',{token:staff})).status,423);
    assert.equal((await f.req('/auth/unlock',{method:'POST',token:staff,body:{user_id:2,password}})).status,403);
    assert.equal((await f.req('/auth/unlock',{method:'POST',token:staff,body:{user_id:1,password}})).status,200);
    assert.equal((await f.req('/medicines/categories',{token:staff})).status,200);
    assert.equal((await f.req('/employees/1',{method:'PUT',token:admin,body:{role:'manager'}})).status,200);
    assert.equal((await f.req('/medicines',{token:staff})).status,401);
    assert.equal((await f.req('/auth/logout',{method:'POST',token:admin,body:{}})).status,200);
    assert.equal((await f.req('/auth/me',{token:admin})).status,401);
  }finally{f.close()}
});
test('all unconnected M-Pesa/card/insurance/credit attempts reject, no provider prompt or merchant ledger write',async()=>{
  const f=fixture();try{const token=await f.login('cashier-test');
    for(const payment_method of ['mpesa','M-Pesa','MPESA',' m_pesa ','card','insurance','credit']){
      const r=await f.req('/pos/sale',{method:'POST',token,body:cash({payment_method,payment_reference:'fictional',payment_confirmed:true}),environment:{...f.env,MPESA_LIVE_MODE:'true'}});
      assert.equal(r.status,503);const b=await r.json();assert.equal(b.provider_prompt_sent,false);assert.equal(b.payment_confirmed,false);assert.equal(b.sale_recorded,false);
    }
    assert.equal(n(f.sql,'sales'),0);assert.equal(n(f.sql,'payments'),0);assert.equal(f.sql.prepare('SELECT quantity FROM batches WHERE id=1').get().quantity,5);
    assert.equal((await f.req('/ai/interactions',{method:'POST',token,body:{customer:'fictional'}})).status,503);
    assert.equal((await f.req('/prescriptions',{method:'POST',token,body:{}})).status,503);
  }finally{f.close()}
});
test('actual cash path atomically records one receipt and stock decrement, same-reference replay and cross-user isolation',async()=>{
  const f=fixture();try{
    const token=await f.login('cashier-test'),other=await f.login('owner-test');const body=cash();
    let r=await f.req('/pos/sale',{method:'POST',token,body});const result=await r.json();assert.equal(r.status,201,JSON.stringify(result));assert.equal(result.status,'completed');assert.equal(result.total,70);assert.equal(result.payment_method,'cash');
    assert.equal(n(f.sql,'payments'),1);assert.equal(n(f.sql,'sales'),1);assert.equal(n(f.sql,'sale_items'),1);assert.equal(f.sql.prepare('SELECT quantity FROM batches WHERE id=1').get().quantity,4);
    r=await f.req('/pos/sale',{method:'POST',token,body});assert.equal(r.status,200);assert.equal((await r.json()).invoice_number,result.invoice_number);
    assert.equal(n(f.sql,'payments'),1);assert.equal(f.sql.prepare('SELECT quantity FROM batches WHERE id=1').get().quantity,4);
    assert.equal((await f.req('/pos/sale',{method:'POST',token,body:{...body,amount_paid:80}})).status,409);
    assert.equal((await f.req('/pos/receipt/'+body.client_request_id,{token:other})).status,404);
    assert.equal((await f.req('/pos/receipt/'+body.client_request_id,{token})).status,200);
    assert.equal((await f.req('/pos/sale',{method:'POST',token,body:cash({items:[{medicine_id:2,quantity:1}],expected_total:10,amount_paid:10})})).status,409);
    assert.equal((await f.req('/pos/sale',{method:'POST',token,body:cash({customer_id:1})})).status,409);
    assert.equal((await f.req('/pos/sale',{method:'POST',token,body:cash({cash_received:false})})).status,400);
    assert.equal((await f.req('/pos/sale',{method:'POST',token,body:cash({expected_total:10})})).status,409);
    assert.equal(n(f.sql,'sales'),1);
  }finally{f.close()}
});
test('a database failure mid-sale rolls back intent, stock, sale, and payment',async()=>{
  const f=fixture();try{
    const token=await f.login('cashier-test');
    f.sql.exec("CREATE TRIGGER fixture_fail BEFORE INSERT ON payments BEGIN SELECT RAISE(ABORT,'synthetic failure'); END");
    const b=cash();const r=await f.req('/pos/sale',{method:'POST',token,body:b});assert.equal(r.status,409);
    for(const t of ['pharmacy_cash_intents','pharmacy_cash_claims','sales','sale_items','payments','inventory_adjustments'])assert.equal(n(f.sql,t),0,t);
    assert.equal(f.sql.prepare('SELECT quantity FROM batches WHERE id=1').get().quantity,5);
  }finally{f.close()}
});
test('sale catalog requires explicit active branch, excludes clinical stock and displays the next FEFO lot price',async()=>{
 const f=fixture();try{
  const token=await f.login('cashier-test');
  f.sql.exec("INSERT INTO branches(id,name,is_active) VALUES(2,'Another fictional branch',1); INSERT INTO batches(id,medicine_id,batch_number,quantity,initial_quantity,purchase_price,selling_price,expiry_date,branch_id,status) VALUES(3,1,'EARLIER',2,2,20,65,'2098-12-31',1,'active'),(4,1,'OTHER',7,7,20,80,'2099-01-01',2,'active');");
  assert.equal((await f.req('/pos/catalog',{token})).status,400);
  assert.equal((await f.req('/pos/branches',{token})).status,200);
  const a=await (await f.req('/pos/catalog?branch_id=1',{token})).json();
  assert.equal(a.medicines.length,1);assert.equal(a.medicines[0].unit_price,65);assert.equal(a.medicines[0].total_stock,2);
  const b=await (await f.req('/pos/catalog?branch_id=2',{token})).json();
  assert.equal(b.medicines[0].unit_price,80);assert.equal(b.medicines[0].total_stock,7);
 }finally{f.close()}
});
