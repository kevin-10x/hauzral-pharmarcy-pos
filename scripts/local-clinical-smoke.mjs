import assert from 'node:assert/strict';
import {Miniflare,convertV4MiniflareOptions} from 'miniflare';
import {build} from 'esbuild';
import {randomBytes,randomUUID} from 'node:crypto';
import {readFileSync} from 'node:fs';
import {schemaStatements} from '../server/database/schema.js';
import {hashPassword} from '../server/security/password.js';
const {outputFiles}=await build({entryPoints:['server/worker.js'],bundle:true,external:['node:crypto'],format:'esm',platform:'browser',target:'es2022',write:false});
const mf=new Miniflare(convertV4MiniflareOptions({host:'127.0.0.1',port:0,modules:true,script:outputFiles[0].text,compatibilityDate:'2025-01-01',compatibilityFlags:['nodejs_compat'],d1Databases:{DB:'00000000-0000-4000-8000-000000000003'},bindings:{PHARMACY_MODE:'single-pharmacy-v1',PHARMACY_DHA_MODE:'required-v1',PHARMACY_AUDIT_KEY:randomBytes(32).toString('hex'),PHARMACY_INSTALLATION_ID:'clinical-workerd',PHARMACY_SECURITY_KEY:randomBytes(32).toString('hex'),DEMO_MODE:'false',PHARMACY_CLINICAL_MODE:'pharmacist-verified-v1'}}));
try{
 const db=await mf.getD1Database('DB');
 await db.batch(schemaStatements.map(s=>db.prepare(s)));
 for(const name of ['0001_secure_installation','0002_clinical','0003_inventory','0004_payments','0005_query_indexes','0006_dha_audit']){
   const migration=readFileSync(new URL('../migrations/'+name+'.sql',import.meta.url),'utf8');
   let statements=[],acc='',inTrigger=false;
   for(const line of migration.split('\n')){
    if(!line.trim()||line.trim().startsWith('--'))continue;
    if(line.trim().startsWith('CREATE TRIGGER'))inTrigger=true;
    acc+=line+'\n';
    if((inTrigger&&line.trim()==='END;')||(!inTrigger&&line.trim().endsWith(';'))){statements.push(acc.trim());acc='';inTrigger=false;}
   }
   assert.equal(acc,'');
   await db.batch(statements.map(s=>db.prepare(s)));
 }
 const pw='synthetic-clinical-local-passphrase',hash=await hashPassword(pw);
 await db.batch([
  db.prepare("INSERT INTO pharmacy_installation(singleton,installation_id,schema_version,enabled) VALUES(1,'clinical-workerd',1,1)"),
  db.prepare("INSERT INTO users(id,username,password,full_name,role,is_active) VALUES(1,'fixture-pharm',?,'Synthetic Pharmacist','pharmacist',1),(2,'fixture-admin',?,'Synthetic Owner','admin',1)").bind(hash,hash),
  db.prepare("INSERT INTO pharmacy_staff_access(user_id,installation_id,enrolled_at) VALUES(1,'clinical-workerd',1),(2,'clinical-workerd',1)"),
  db.prepare("INSERT INTO pharmacy_clinical_staff(user_id,license_number,verified_until,enabled) VALUES(1,'FIXTURE','2099-12-31',1)"),
  db.prepare("INSERT INTO branches(id,name,is_active) VALUES(1,'Fictional branch',1)"),
  db.prepare("INSERT INTO customers(id,name,allergies) VALUES(1,'Fictional Patient','Fictional warning')"),
  db.prepare("INSERT INTO medicines(id,brand_name,generic_name,default_selling_price,purchase_price,vat_rate,prescription_required,controlled_drug,is_active) VALUES(1,'Example Packet','Synthetic',70,20,0,1,0,1)"),
  db.prepare("INSERT INTO batches(id,medicine_id,batch_number,quantity,initial_quantity,purchase_price,selling_price,expiry_date,branch_id,status) VALUES(1,1,'TEST',2,2,20,70,'2098-12-31',1,'active'),(2,1,'TEST2',5,5,20,75,'2099-12-31',1,'active')")
 ]);
 const request=async(path,{method='GET',body,token}={})=>mf.dispatchFetch('https://localhost/api'+path,{method,headers:{'Content-Type':'application/json',...(token?{Authorization:'Bearer '+token}:{})},...(body===undefined?{}:{body:JSON.stringify(body)})});
 let response=await request('/auth/login',{method:'POST',body:{username:'fixture-pharm',password:pw}});assert.equal(response.status,200);const token=(await response.json()).token;
 const d={client_request_id:randomUUID(),customer_id:1,doctor_name:'Synthetic Prescriber',doctor_license:'FIXTURE',source_reference:'Original '+randomUUID(),prescription_date:'2026-12-30',valid_until:'2099-12-31',original_verified:true,status:'active',items:[{medicine_id:1,dosage:'original only',frequency:'original only',duration:'original only',quantity_prescribed:4,quantity_dispensed:0}]};
 response=await request('/prescriptions',{method:'POST',body:d,token});
 const rx=await response.json();assert.equal(response.status,201,JSON.stringify(rx));assert.equal(rx.clinical_verified,true);assert.equal(rx.items.length,1);
 const body={branch_id:1,items:[{id:rx.items[0].id,quantity:3,expected_dispensed:0}]};
 response=await request('/prescriptions/'+rx.id+'/quote',{method:'POST',body,token});assert.equal(response.status,200);const q=await response.json();assert.equal(q.total_amount,215);
 const dispense={...body,client_request_id:randomUUID(),quote_token:q.quote_token,expected_total:q.total_amount,amount_paid:220,payment_method:'cash',cash_received:true,batch_verified:true,clinically_reviewed:true};
 response=await request('/prescriptions/'+rx.id+'/dispense',{method:'POST',body:dispense,token});const r=await response.json();assert.equal(response.status,201,JSON.stringify(r));assert.equal(r.prescription.status,'partial');assert.equal(r.receipt.change_amount,5);
 response=await request('/prescriptions/'+rx.id+'/dispense',{method:'POST',body:dispense,token});assert.equal(response.status,200);assert.equal((await response.json()).receipt.invoice_number,r.receipt.invoice_number);
 assert.equal((await db.prepare('SELECT COUNT(*) n FROM payments').first()).n,1);assert.equal((await db.prepare('SELECT quantity FROM batches WHERE id=1').first()).quantity,0);assert.equal((await db.prepare('SELECT quantity FROM batches WHERE id=2').first()).quantity,4);
 // New reference with old quote must never transact.
 response=await request('/prescriptions/'+rx.id+'/dispense',{method:'POST',body:{...dispense,client_request_id:randomUUID()},token});assert.equal(response.status,409);
 assert.equal((await db.prepare('SELECT COUNT(*) n FROM payments').first()).n,1);
 console.log('PASS actual local Cloudflare workerd/D1: licensed pharmacy registration, FEFO cash dispensing, exact replay, duplicate/stale request rejection, atomic linked stock and payment ledger.');
}finally{await mf.dispose();}
