import assert from 'node:assert/strict';
import {Miniflare,convertV4MiniflareOptions} from 'miniflare';
import {build} from 'esbuild';
import {randomBytes,randomUUID} from 'node:crypto';
import {readFileSync} from 'node:fs';
import {schemaStatements} from '../server/database/schema.js';
import {hashPassword} from '../server/security/password.js';

const {outputFiles}=await build({entryPoints:['server/worker.js'],bundle:true,external:['node:crypto'],format:'esm',platform:'browser',target:'es2022',write:false});
const mf=new Miniflare(convertV4MiniflareOptions({host:'127.0.0.1',port:0,modules:true,script:outputFiles[0].text,compatibilityDate:'2025-01-01',compatibilityFlags:['nodejs_compat'],d1Databases:{DB:'00000000-0000-4000-8000-000000000003'},bindings:{PHARMACY_MODE:'single-pharmacy-v1',PHARMACY_DHA_MODE:'required-v1',PHARMACY_AUDIT_KEY:randomBytes(32).toString('hex'),PHARMACY_INSTALLATION_ID:'inventory-test',PHARMACY_SECURITY_KEY:randomBytes(32).toString('hex'),DEMO_MODE:'false'}}));
try{
 const db=await mf.getD1Database('DB');
 await db.batch(schemaStatements.map(s=>db.prepare(s)));
 for(const file of ['0001_secure_installation.sql','0002_clinical.sql','0003_inventory.sql','0004_payments.sql','0005_query_indexes.sql','0006_dha_audit.sql']){
   const migration=readFileSync(new URL('../migrations/'+file,import.meta.url),'utf8');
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
 const pw='synthetic-inventory-test-passphrase',hash=await hashPassword(pw);
 await db.batch([
   db.prepare("INSERT INTO pharmacy_installation(singleton,installation_id,schema_version,enabled) VALUES(1,'inventory-test',1,1)"),
   db.prepare("INSERT INTO users(id,username,password,full_name,role,is_active) VALUES(1,'fixture-cashier',?,'Fictional Cashier','cashier',1),(2,'fixture-owner',?,'Fictional Owner','admin',1),(3,'fixture-manager',?,'Fictional Manager','manager',1),(4,'fixture-pharmacist',?,'Fictional Pharmacist','pharmacist',1)").bind(hash,hash,hash,hash),
   db.prepare("INSERT INTO pharmacy_staff_access(user_id,installation_id,enrolled_at) VALUES(1,'inventory-test',1),(2,'inventory-test',1),(3,'inventory-test',1),(4,'inventory-test',1)"),
   db.prepare("INSERT INTO branches(id,name,is_active) VALUES(1,'Fictional Branch A',1),(2,'Fictional Branch B',1),(3,'Closed Branch',0)"),
   db.prepare("INSERT INTO suppliers(id,name,is_active) VALUES(1,'Fictional Supplier A',1),(2,'Inactive Supplier',0)"),
   db.prepare("INSERT INTO medicines(id,brand_name,generic_name,default_selling_price,purchase_price,vat_rate,prescription_required,controlled_drug,is_active) VALUES(1,'Example OTC','Synthetic',70,20,0,0,0,1),(2,'Example Controlled','Synthetic',70,20,0,1,1,1),(3,'Example RX','Synthetic',10,0,0,1,0,1)"),
   db.prepare("INSERT INTO batches(id,medicine_id,batch_number,quantity,initial_quantity,purchase_price,selling_price,expiry_date,supplier_id,branch_id,status) VALUES(1,1,'LEGACY-UNASSIGNED',5,5,20,70,'2099-12-31',1,NULL,'active'),(2,1,'EXPIRED',5,5,20,70,'2000-01-01',1,1,'active'),(3,1,'SECOND-BRANCH',7,7,20,70,'2099-12-31',1,2,'active')")
 ]);
 const request=async(path,{method='GET',body,token}={})=>{
   const r=await mf.dispatchFetch('https://localhost/api'+path,{method,headers:{'Content-Type':'application/json',...(token?{Authorization:'Bearer '+token}:{})},...(body===undefined?{}:{body:JSON.stringify(body)})});
   return {status:r.status,body:await r.json()};
 };
 const expect=async(p,options,code)=>{const r=await request(p,options);assert.equal(r.status,code,JSON.stringify(r));return r.body;};
 const login=async username=>(await expect('/auth/login',{method:'POST',body:{username,password:pw}},200)).token;
 const cashier=await login('fixture-cashier'),owner=await login('fixture-owner'),manager=await login('fixture-manager'),pharmacist=await login('fixture-pharmacist');
 const stock=(overrides={})=>({client_request_id:randomUUID(),medicine_id:1,branch_id:1,batch_number:'LOT-A',quantity:10,purchase_price:20,selling_price:70,expiry_date:'2099-12-31',supplier_id:1,external_receipt:'INV-01',physical_stock_received:true,...overrides});
 const adjust=(overrides={})=>({client_request_id:randomUUID(),medicine_id:1,branch_id:1,batch_id:lot.id,expected_quantity:10,adjustment_type:'remove',quantity:3,reason:'Physical count correction',count_confirmed:true,...overrides});
 const receive=(body,token,code)=>expect('/inventory/stock-in',{method:'POST',body,token},code);
 const correction=(body,token,code)=>expect('/inventory/adjust',{method:'POST',body,token},code);
 await expect('/inventory/options',{},401);
 await expect('/inventory/options',{token:cashier},403);
 const options=await expect('/inventory/options',{token:pharmacist},200);assert.deepEqual(options.branches.map(b=>b.id),[1,2]);assert.deepEqual(options.suppliers,[{id:1,name:'Fictional Supplier A'}]);
 await receive(stock(),cashier,403);
 await receive(stock({quantity:-1}),owner,400);
 await receive(stock({quantity:1.2}),owner,400);
 await receive(stock({physical_stock_received:false}),owner,400);
 await receive(stock({purchase_price:1.001}),owner,400);
 await receive(stock({supplier_id:2}),owner,409);
 await receive(stock({branch_id:3}),owner,409);
 await receive(stock({medicine_id:2}),pharmacist,409);
 await receive(stock({expiry_date:'2099-02-30'}),owner,400);
 await receive(stock({expiry_date:'2000-01-01'}),owner,400);
 await receive(stock({batch_number:'LEGACY-UNASSIGNED'}),owner,409);
 assert.equal((await db.prepare('SELECT COUNT(*) n FROM pharmacy_inventory_operations').first()).n,0);
 const first=stock();const receipt=await receive(first,owner,201);assert.equal(receipt.after_quantity,10);
 const lot=await db.prepare("SELECT * FROM batches WHERE batch_number='LOT-A' AND branch_id=1").first();
 assert.equal(lot.quantity,10);assert.equal(lot.initial_quantity,10);assert.equal(lot.supplier_id,1);
 assert.deepEqual(await receive(first,owner,200),receipt);
 assert.deepEqual(await expect('/inventory/receipt/'+first.client_request_id,{token:owner},200),receipt);
 await expect('/inventory/receipt/'+first.client_request_id,{token:manager},404);
 await receive({...first,quantity:11},owner,409);
 await receive(stock({external_receipt:' inv-01 ',batch_number:'lot-a'}),manager,409);
 await receive(stock({external_receipt:'INV-02',purchase_price:21}),manager,409);
 assert.equal((await db.prepare('SELECT quantity FROM batches WHERE id=?').bind(lot.id).first()).quantity,10);
 const extra=await receive(stock({external_receipt:'INV-02',quantity:2}),manager,201);assert.equal(extra.before_quantity,10);assert.equal(extra.after_quantity,12);
 const branchB=await receive(stock({branch_id:2,external_receipt:'INV-03',quantity:4}),pharmacist,201);assert.equal(branchB.after_quantity,4);
 const rows=await expect('/inventory/adjustable-batches/1',{token:owner},200);
 assert(rows.some(x=>x.branch_id===2&&x.quantity===4));
 assert(!rows.some(x=>x.batch_number==='LEGACY-UNASSIGNED'));
 await correction(adjust({expected_quantity:12,quantity:13}),owner,400);
 await correction(adjust({expected_quantity:12,branch_id:2}),owner,409);
 await correction(adjust({expected_quantity:12,medicine_id:3}),owner,409);
 await correction(adjust({expected_quantity:12,count_confirmed:false}),owner,400);
 await correction(adjust({expected_quantity:10}),owner,409);
 const removal=adjust({expected_quantity:12});const correctionReceipt=await correction(removal,owner,201);assert.equal(correctionReceipt.after_quantity,9);
 assert.deepEqual(await correction(removal,owner,200),correctionReceipt);
 const parallel=await Promise.all([
   request('/inventory/adjust',{method:'POST',token:manager,body:adjust({expected_quantity:9,quantity:3})}),
   request('/inventory/adjust',{method:'POST',token:owner,body:adjust({expected_quantity:9,quantity:3})})
 ]);
 assert.deepEqual(parallel.map(r=>r.status).sort(),[201,409]);
 assert.equal((await db.prepare('SELECT quantity FROM batches WHERE id=?').bind(lot.id).first()).quantity,6);
 assert.equal((await db.prepare('SELECT initial_quantity FROM batches WHERE id=?').bind(lot.id).first()).initial_quantity,12);
 await correction(adjust({batch_id:2,expected_quantity:5,adjustment_type:'add',quantity:2}),owner,409);
 await correction(adjust({batch_id:2,expected_quantity:5,quantity:2}),owner,201);
 await expect('/inventory/quick-reorder',{method:'POST',token:owner,body:{medicine_id:1,quantity:10}},503);
 // Explicit cancellation prevents an interrupted request from recording this reference later.
 const abandoned=stock({batch_number:'ABANDON',external_receipt:'INV-ABANDON'});
 let canceled=await expect('/inventory/receipt/'+abandoned.client_request_id+'/abandon',{method:'POST',body:{confirm_abandon:true},token:owner},200);
 assert.equal(canceled.status,'abandoned');
 assert.equal((await expect('/inventory/receipt/'+abandoned.client_request_id,{token:owner},200)).status,'abandoned');
 await receive(abandoned,owner,409);
 const recordedInstead=await expect('/inventory/receipt/'+first.client_request_id+'/abandon',{method:'POST',body:{confirm_abandon:true},token:owner},200);
 assert.deepEqual(recordedInstead,receipt);
 assert.equal((await db.prepare("SELECT COUNT(*) n FROM batches WHERE batch_number='ABANDON'").first()).n,0);
 const n=(await db.prepare('SELECT COUNT(*) n FROM pharmacy_inventory_operations').first()).n;
 const auditN=(await db.prepare('SELECT COUNT(*) n FROM inventory_adjustments').first()).n;assert.equal(n,auditN);assert.equal(n,6);
 assert.equal((await db.prepare('SELECT COUNT(*) n FROM purchases').first()).n,0);
 assert.equal((await db.prepare('SELECT COUNT(*) n FROM payments').first()).n,0);
 await assert.rejects(db.prepare('DELETE FROM pharmacy_inventory_operations').run());
 await assert.rejects(db.prepare("UPDATE pharmacy_inventory_operations SET reason='changed'").run());
 await db.prepare("CREATE TRIGGER inventory_test_force_rollback BEFORE INSERT ON inventory_adjustments BEGIN SELECT RAISE(ABORT,'test_rollback'); END;").run();
 await receive(stock({batch_number:'ROLLBACK',external_receipt:'INV-FAIL'}),owner,409);
 assert.equal((await db.prepare("SELECT COUNT(*) n FROM batches WHERE batch_number='ROLLBACK'").first()).n,0);
 assert.equal((await db.prepare('SELECT COUNT(*) n FROM pharmacy_inventory_operations').first()).n,n);
 assert.equal((await db.prepare("SELECT quantity FROM batches WHERE id=?").bind(lot.id).first()).quantity,6);
 console.log('PASS isolated workerd/D1: actual staff-authenticated inventory HTTP endpoints, role and active-branch/supplier checks, expired/controlled/ambiguous lots, physical receipt, immutable audit, unchanged metadata, cross-user delivery-document duplicate rejection, replay receipt recovery, stale-count/parallel race, rollback, zero fabricated financial transactions.');
}finally{await mf.dispose();}
