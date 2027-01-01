// Isolated runtime. All outbound calls are routed to a local fake Paystack Worker.
import assert from 'node:assert/strict';
import {Miniflare,convertV4MiniflareOptions} from 'miniflare';
import {build} from 'esbuild';
import {randomBytes,randomUUID,createHmac} from 'node:crypto';
import {readFileSync} from 'node:fs';
import {schemaStatements} from '../server/database/schema.js';
import {hashPassword} from '../server/security/password.js';
const fakeKey='sk_'+'live_'+'SYNTHETICFIXTURE'.repeat(3),hook='whsec_SYNTHETIC_NOT_REAL_1234567890',id='retail-workerd-fixture',origin='https://pharmacy.local.invalid',merchant='12345',key=randomBytes(32).toString('hex');
const binding=createHmac('sha256',key).update(JSON.stringify(['retail-merchant-v1',id,merchant,fakeKey,hook])).digest('hex');
const {outputFiles}=await build({entryPoints:['server/worker.js'],bundle:true,external:['node:crypto'],format:'esm',platform:'browser',target:'es2022',write:false});
const mock=`
let one=null;
export default {async fetch(req){
 const url=new URL(req.url);if(url.origin!=='https://api.paystack.co'||req.headers.get('Authorization')!=='Bearer ${fakeKey}')return new Response(null,{status:400});
 if(url.pathname==='/transaction/initialize'){
   if(one)return new Response(null,{status:409});
   one=await req.json();return Response.json({status:true,data:{reference:one.reference,authorization_url:'https://checkout.paystack.com/fixture_only'}});
 }
 if(one&&url.pathname==='/transaction/verify/'+one.reference)return Response.json({status:true,data:{id:4455,domain:'live',status:'success',reference:one.reference,amount:one.amount,currency:one.currency,channel:one.channels[0],customer:{email:one.email},metadata:JSON.parse(one.metadata),integration:12345,paid_at:new Date().toISOString(),split:{},subaccount:{}}});
 return new Response(null,{status:404});
}};
`;
const mf=new Miniflare(convertV4MiniflareOptions({host:'127.0.0.1',port:0,workers:[
 {name:'pharmacy',modules:true,script:outputFiles[0].text,compatibilityDate:'2025-01-01',compatibilityFlags:['nodejs_compat'],d1Databases:{DB:'00000000-0000-4000-8000-000000000003'},outboundService:'mock-provider',
 bindings:{PHARMACY_MODE:'single-pharmacy-v1',PHARMACY_DHA_MODE:'required-v1',PHARMACY_AUDIT_KEY:randomBytes(32).toString('hex'),PHARMACY_INSTALLATION_ID:id,PHARMACY_SECURITY_KEY:key,DEMO_MODE:'false',PHARMACY_RETAIL_ENABLED:'true',PHARMACY_RETAIL_PAYSTACK_SECRET:fakeKey,PHARMACY_RETAIL_WEBHOOK_SECRET:hook,PHARMACY_RETAIL_MERCHANT_ID:merchant,PHARMACY_RETAIL_ORIGIN:origin}},
 {name:'mock-provider',modules:true,script:mock,compatibilityDate:'2025-01-01',outboundService:'mock-provider'}
]}));
try{
 const db=await mf.getD1Database('DB','pharmacy');
 await db.batch(schemaStatements.map(s=>db.prepare(s)));
 for(const m of ['0001_secure_installation.sql','0002_clinical.sql','0003_inventory.sql','0004_payments.sql','0005_query_indexes.sql','0006_dha_audit.sql']){
  const migration=readFileSync(new URL('../migrations/'+m,import.meta.url),'utf8');let statements=[],acc='',inTrigger=false;
  for(const line of migration.split('\n')){
   if(!line.trim()||line.trim().startsWith('--'))continue;
   if(line.trim().startsWith('CREATE TRIGGER'))inTrigger=true;
   acc+=line+'\n';
   if((inTrigger&&line.trim()==='END;')||(!inTrigger&&line.trim().endsWith(';'))){statements.push(acc.trim());acc='';inTrigger=false;}
  }
  assert.equal(acc,'');await db.batch(statements.map(s=>db.prepare(s)));
 }
 const pw='synthetic-workerd-local-passphrase',hash=await hashPassword(pw);
 await db.batch([
  db.prepare('INSERT INTO pharmacy_installation(singleton,installation_id,schema_version,enabled) VALUES(1,?,1,1)').bind(id),
  db.prepare('INSERT INTO pharmacy_retail_account(installation_id,merchant_id,key_binding,enabled) VALUES(?,?,?,1)').bind(id,merchant,binding),
  db.prepare("INSERT INTO users(id,username,password,full_name,role,is_active) VALUES(1,'fixture-cashier',?,'Sample Cashier','cashier',1)").bind(hash),
  db.prepare('INSERT INTO pharmacy_staff_access(user_id,installation_id,enrolled_at) VALUES(1,?,1)').bind(id),
  db.prepare("INSERT INTO branches(id,name,is_active) VALUES(1,'Fictional branch',1)"),
  db.prepare("INSERT INTO medicines(id,brand_name,generic_name,default_selling_price,purchase_price,vat_rate,prescription_required,controlled_drug,is_active) VALUES(1,'Example Packet','Synthetic',70,20,0,0,0,1)"),
  db.prepare("INSERT INTO batches(id,medicine_id,batch_number,quantity,initial_quantity,purchase_price,selling_price,expiry_date,branch_id,status) VALUES(1,1,'TEST',5,5,20,70,'2099-12-31',1,'active')")
 ]);
 const request=(path,{method='GET',body,token,headers={}}={})=>mf.dispatchFetch(origin+'/api'+path,{method,headers:{'Content-Type':'application/json',...(token?{Authorization:'Bearer '+token}:{}),...headers},...(body===undefined?{}:{body:typeof body==='string'?body:JSON.stringify(body)})});
 let r=await request('/auth/login',{method:'POST',body:{username:'fixture-cashier',password:pw}});assert.equal(r.status,200);const token=(await r.json()).token;
 const b={items:[{medicine_id:1,quantity:1}],client_request_id:randomUUID(),payment_method:'mpesa',payer_email:'fake@example.invalid',payer_consent:true,expected_total:70,branch_id:1};
 r=await request('/retail/initialize',{method:'POST',body:b,token});const pending=await r.json();assert.equal(r.status,201,JSON.stringify(pending));assert.equal(pending.status,'pending');assert.equal(pending.receipt,null);
 assert.equal((await db.prepare('SELECT COUNT(*) n FROM sales').first()).n,0);assert.equal((await db.prepare('SELECT quantity FROM batches WHERE id=1').first()).quantity,4);
 const raw=JSON.stringify({event:'charge.success',data:{reference:pending.reference}}),ts=Math.floor(Date.now()/1000),sig=createHmac('sha512',hook).update(ts+'.').update(raw).digest('hex');
 for(let n=0;n<2;n++){
  r=await request('/retail/webhook',{method:'POST',body:raw,headers:{'Paystack-Signature':`t=${ts},v1=whk_fixture:${sig}`}});assert.equal(r.status,200,await r.text());
 }
 r=await request('/retail/status/'+pending.reference,{token});const done=await r.json();assert.equal(done.status,'completed');assert.equal(done.receipt.provider_verified,true);
 assert.equal((await db.prepare('SELECT COUNT(*) n FROM sales').first()).n,1);assert.equal((await db.prepare('SELECT COUNT(*) n FROM payments').first()).n,1);assert.equal((await db.prepare('SELECT quantity FROM batches WHERE id=1').first()).quantity,4);
 console.log('PASS: actual local workerd/D1 retail reservation, mock provider hosted init, signed webhook plus verify and exact-once ledger; zero real network or charges.');
}finally{await mf.dispose();}
