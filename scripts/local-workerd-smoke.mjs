import assert from 'node:assert/strict';
import {Miniflare,convertV4MiniflareOptions} from 'miniflare';
import {build} from 'esbuild';
import {randomBytes,randomUUID} from 'node:crypto';
import {readFileSync} from 'node:fs';
import {schemaStatements} from '../server/database/schema.js';
import {hashPassword} from '../server/security/password.js';
const {outputFiles}=await build({entryPoints:['server/worker.js'],bundle:true,external:['node:crypto'],format:'esm',platform:'browser',target:'es2022',write:false});
const mf=new Miniflare(convertV4MiniflareOptions({host:'127.0.0.1',port:0,modules:true,script:outputFiles[0].text,compatibilityDate:'2025-01-01',compatibilityFlags:['nodejs_compat'],d1Databases:{DB:'00000000-0000-4000-8000-000000000002'},bindings:{PHARMACY_MODE:'single-pharmacy-v1',PHARMACY_DHA_MODE:'required-v1',PHARMACY_AUDIT_KEY:randomBytes(32).toString('hex'),PHARMACY_INSTALLATION_ID:'test-workerd',PHARMACY_SECURITY_KEY:randomBytes(32).toString('hex'),DEMO_MODE:'false'}}));
try{
 const db=await mf.getD1Database('DB');
 await db.batch(schemaStatements.map(s=>db.prepare(s)));
 // Use the same SQL, splitting only complete statements at semicolon + newline, preserving trigger bodies.
 const migration=['0001_secure_installation','0002_clinical','0003_inventory','0004_payments','0005_query_indexes','0006_dha_audit'].map(n=>readFileSync(new URL('../migrations/'+n+'.sql',import.meta.url),'utf8')).join('\n');
 let statements=[],acc='',inTrigger=false;
 for(const line of migration.split('\n')){
   if(!line.trim()||line.trim().startsWith('--'))continue;
   if(line.trim().startsWith('CREATE TRIGGER'))inTrigger=true;
   acc+=line+'\n';
   if((inTrigger&&line.trim()==='END;')||(!inTrigger&&line.trim().endsWith(';'))){statements.push(acc.trim());acc='';inTrigger=false;}
 }
 assert.equal(acc,'');
 await db.batch(statements.map(s=>db.prepare(s)));
 const pw='synthetic-workerd-local-passphrase',hash=await hashPassword(pw);
 await db.batch([
  db.prepare("INSERT INTO pharmacy_installation(singleton,installation_id,schema_version,enabled) VALUES(1,'test-workerd',1,1)"),
  db.prepare("INSERT INTO users(id,username,password,full_name,role,is_active) VALUES(1,'fixture-cashier',?,'Sample Cashier','cashier',1),(2,'fixture-admin',?,'Sample Owner','admin',1)").bind(hash,hash),
  db.prepare("INSERT INTO pharmacy_staff_access(user_id,installation_id,enrolled_at) VALUES(1,'test-workerd',1),(2,'test-workerd',1)"),
  db.prepare("INSERT INTO branches(id,name,is_active) VALUES(1,'Fictional branch',1)"),
  db.prepare("INSERT INTO medicines(id,brand_name,generic_name,default_selling_price,purchase_price,vat_rate,prescription_required,controlled_drug,is_active) VALUES(1,'Example Packet','Synthetic',70,20,0,0,0,1)"),
  db.prepare("INSERT INTO batches(id,medicine_id,batch_number,quantity,initial_quantity,purchase_price,selling_price,expiry_date,branch_id,status) VALUES(1,1,'TEST',5,5,20,70,'2099-12-31',1,'active')"),
  db.prepare("INSERT INTO sales(id,user_id,branch_id,total_amount,payment_method,amount_paid,status) VALUES(999,1,1,70,'mpesa',70,'completed')")
 ]);
 const request=async(path,{method='GET',body,token}={})=>mf.dispatchFetch('https://localhost/api'+path,{method,headers:{'Content-Type':'application/json',...(token?{Authorization:'Bearer '+token}:{})},...(body===undefined?{}:{body:JSON.stringify(body)})});
 assert.equal((await request('/health')).status,200);
 assert.equal((await request('/customers')).status,401);
 let response=await request('/auth/login',{method:'POST',body:{username:'fixture-cashier',password:pw}});assert.equal(response.status,200);const token=(await response.json()).token;
 assert.equal((await request('/prescriptions',{token})).status,403);
 const body={items:[{medicine_id:1,quantity:1}],client_request_id:randomUUID(),payment_method:'cash',cash_received:true,expected_total:70,amount_paid:70,branch_id:1};
 response=await request('/pos/sale',{method:'POST',token,body:{...body,payment_method:'mpesa'}});assert.equal(response.status,503);
 response=await request('/pos/sale',{method:'POST',token,body});const first=await response.json();assert.equal(response.status,201,JSON.stringify(first));assert.equal(first.total,70);
 response=await request('/pos/sale',{method:'POST',token,body});assert.equal(response.status,200);assert.equal((await response.json()).invoice_number,first.invoice_number);
 assert.equal((await db.prepare('SELECT COUNT(*) n FROM payments').first()).n,1);
 assert.equal((await db.prepare('SELECT quantity FROM batches WHERE id=1').first()).quantity,4);
 response=await request('/auth/login',{method:'POST',body:{username:'fixture-admin',password:pw}});assert.equal(response.status,200);const admin=(await response.json()).token;
 response=await request('/pos/sales',{token:admin});assert.equal(response.status,200);const list=await response.json();assert.equal(list.sales.length,1);assert.equal(list.sales[0].payment_method,'cash');
 console.log('PASS: actual local Cloudflare workerd/D1 login, role isolation, M-Pesa fail closed, atomic cash, same-ref replay, historical simulated rows excluded.');
}finally{await mf.dispose();}
