// Synthetic provider responses only. No real credentials, charges, network or medical data.
import test from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { readFileSync } from 'node:fs';
import { randomBytes, randomUUID, createHmac } from 'node:crypto';
import {hashPassword} from '../server/security/password.js';
import { schemaStatements } from '../server/database/schema.js';
import { adapter } from '../server/security/sqlite-adapter.js';
import { config } from '../server/security/session.js';
import { retailKeyBinding } from '../server/security/retail-payment.js';
import worker from '../server/worker.js';
const password='synthetic-staff-test-passphrase';
const pHash=await hashPassword(password);
const fakeKey='sk_live_'+'SYNTHETIC_NOT_REAL'.replaceAll('_','')+'12345678901234567890';
const fakeWebhook='whsec_SYNTHETIC_FIXTURE_NO_NETWORK';
const fakePayer='fixture-only@example.invalid';
async function fixture(id='pharmacy-isolated-retail'){
  const sql=new DatabaseSync(':memory:');sql.exec('PRAGMA foreign_keys=ON');
  for(const s of schemaStatements)sql.exec(s);
  for(const m of ['0001_secure_installation.sql','0002_clinical.sql','0003_inventory.sql','0004_payments.sql','0005_query_indexes.sql','0006_dha_audit.sql'])sql.exec(readFileSync(new URL('../migrations/'+m,import.meta.url),'utf8'));
  sql.prepare('INSERT INTO pharmacy_installation(singleton,installation_id,schema_version,enabled) VALUES(1,?,1,1)').run(id);
  for(const [n,user,role] of [[1,'cashier-test','cashier'],[2,'owner-test','admin'],[3,'cashier-other','cashier']]){
    sql.prepare('INSERT INTO users(id,username,password,full_name,role,is_active) VALUES(?,?,?,?,?,1)').run(n,user,pHash,'Fictional '+role,role);
    sql.prepare('INSERT INTO pharmacy_staff_access(user_id,installation_id,enabled,enrolled_at) VALUES(?,?,1,1)').run(n,id);
  }
  sql.exec(`
    INSERT INTO branches(id,name,is_active) VALUES(1,'Fictional branch',1);
    INSERT INTO medicines(id,brand_name,generic_name,default_selling_price,purchase_price,vat_rate,prescription_required,controlled_drug,is_active)
      VALUES(1,'Synthetic packet','Synthetic',70,20,0,0,0,1),(2,'Synthetic Rx','Synthetic',10,2,0,1,0,1);
    INSERT INTO batches(id,medicine_id,batch_number,quantity,initial_quantity,purchase_price,selling_price,expiry_date,branch_id,status)
      VALUES(1,1,'TEST-A',5,5,20,70,'2099-01-01',1,'active'),(2,2,'TEST-RX',5,5,2,10,'2099-01-01',1,'active');
  `);
  const env={DB:adapter(sql),PHARMACY_MODE:'single-pharmacy-v1',PHARMACY_DHA_MODE:'required-v1',PHARMACY_AUDIT_KEY:randomBytes(32).toString('hex'),PHARMACY_INSTALLATION_ID:id,PHARMACY_SECURITY_KEY:randomBytes(32).toString('hex'),DEMO_MODE:'false',
    PHARMACY_RETAIL_ENABLED:'true',PHARMACY_RETAIL_PAYSTACK_SECRET:fakeKey,PHARMACY_RETAIL_WEBHOOK_SECRET:fakeWebhook,PHARMACY_RETAIL_MERCHANT_ID:'98765',PHARMACY_RETAIL_ORIGIN:'https://pharmacy.example.invalid'};
  sql.prepare('INSERT INTO pharmacy_retail_account(installation_id,merchant_id,key_binding,enabled) VALUES(?,?,?,1)').run(id,env.PHARMACY_RETAIL_MERCHANT_ID,await retailKeyBinding(config(env),env.PHARMACY_RETAIL_MERCHANT_ID,fakeKey,fakeWebhook));
  function req(path,{method='GET',body,token,headers={},environment=env}={}){
    return worker.fetch(new Request('https://pharmacy.example.invalid/api'+path,{method,headers:{'Content-Type':'application/json',...(token?{Authorization:'Bearer '+token}:{}),...headers},...(body===undefined?{}:{body:typeof body==='string'?body:JSON.stringify(body)})}),environment);
  }
  async function login(username){let r=await req('/auth/login',{method:'POST',body:{username,password}});assert.equal(r.status,200);return (await r.json()).token;}
  const n=t=>sql.prepare('SELECT COUNT(*) n FROM '+t).get().n;
  const stock=()=>sql.prepare('SELECT quantity FROM batches WHERE id=1').get().quantity;
  return {sql,env,req,login,n,stock,close:()=>sql.close()};
}
const request=(o={})=>({client_request_id:randomUUID(),items:[{medicine_id:1,quantity:1}],payment_method:'mpesa',payer_email:fakePayer,payer_consent:true,expected_total:70,branch_id:1,discount:0,discount_type:'amount',...o});
function fakeProvider(t){
  const original=globalThis.fetch;const state={calls:[],initialized:new Map(),status:'pending',overrides:{},initializeUrl:'https://checkout.paystack.com/synthetic_checkout',timeout:false,pid:30000};
  globalThis.fetch=async(url,opt)=>{
    assert.ok(url.startsWith('https://api.paystack.co/'),'Unexpected network');assert.equal(opt.headers.Authorization,'Bearer '+fakeKey);assert.equal(opt.redirect,'manual');
    if(url.endsWith('/transaction/initialize')){
      const b=JSON.parse(opt.body);assert.equal(b.amount,7000);assert.equal(b.currency,'KES');assert.equal(b.email,fakePayer);assert.equal(b.callback_url,'https://pharmacy.example.invalid/payment-return');
      assert.equal(b.channels.length,1);assert.ok(['card','mobile_money'].includes(b.channels[0]));assert.equal(Object.keys(JSON.parse(b.metadata)).length,2);
      for(const k of ['items','patient','customer_id','prescription_id','card','pin','otp','subaccount','split'])assert.ok(!(k in b));
      state.calls.push('initialize');state.initialized.set(b.reference,{...b,providerId:state.pid++});
      if(state.timeout)throw Error('Synthetic network interruption');
      return Response.json({status:true,data:{reference:b.reference,authorization_url:state.initializeUrl}});
    }
    const ref=url.split('/').at(-1);state.calls.push('verify');
    const b=state.initialized.get(ref);assert.ok(b);
    return Response.json({status:true,data:{id:b.providerId,domain:'live',currency:b.currency,amount:b.amount,reference:ref,status:state.status,channel:b.channels[0],
      customer:{email:b.email},metadata:JSON.parse(b.metadata),integration:98765,paid_at:new Date().toISOString(),subaccount:{},split:{},...state.overrides}});
  };
  t.after(()=>{globalThis.fetch=original;});
  return state;
}
function event(ref,{timestamp=Math.floor(Date.now()/1000),secret=fakeWebhook}={}){
  const raw=JSON.stringify({event:'charge.success',data:{reference:ref,amount:1,status:'success'}});
  const sig=createHmac('sha512',secret).update(timestamp+'.').update(raw).digest('hex');
  return {method:'POST',body:raw,headers:{'Paystack-Signature':`t=${timestamp},v1=whk_fixture:${sig}`}};
}
test('disabled, test key, wrong key binding, unauthenticated or clinical cart never initiates a provider charge',async t=>{
  const p=fakeProvider(t),f=await fixture();try{
    const token=await f.login('cashier-test');
    assert.equal((await f.req('/retail/initialize',{method:'POST',body:request()})).status,401);
    for(const environment of [{...f.env,PHARMACY_RETAIL_ENABLED:'false'},{...f.env,PHARMACY_RETAIL_PAYSTACK_SECRET:'sk_test_fixture'},{...f.env,PHARMACY_RETAIL_MERCHANT_ID:'98766'},{...f.env,PHARMACY_RETAIL_ORIGIN:'https://other.example.invalid'}])
      assert.equal((await f.req('/retail/initialize',{method:'POST',body:request(),token,environment})).status,503);
    for(const body of [request({payer_consent:false}),request({prescription_id:1}),request({payment_confirmed:true}),request({items:[{medicine_id:2,quantity:1}],expected_total:10}),request({expected_total:1})])
      assert.ok([400,409].includes((await f.req('/retail/initialize',{method:'POST',body,token})).status));
    assert.equal(p.calls.length,0);assert.equal(f.n('sales'),0);assert.equal(f.stock(),5);
  }finally{f.close()}
});
test('pending hosted M-Pesa, no receipt until authoritative verify, idempotent callback and exact amount/metadata/channel checks',async t=>{
  const p=fakeProvider(t),f=await fixture();try{
    const token=await f.login('cashier-test'),other=await f.login('cashier-other');const b=request();
    let r=await f.req('/retail/initialize',{method:'POST',body:b,token});let v=await r.json();assert.equal(r.status,201,JSON.stringify(v));assert.equal(v.status,'pending');assert.equal(v.checkout_url,'https://checkout.paystack.com/synthetic_checkout');assert.equal(v.receipt,null);const ref=v.reference;
    assert.equal(f.stock(),4);assert.equal(f.n('sales'),0);assert.equal(f.n('payments'),0);
    assert.equal((await f.req('/pos/sale',{method:'POST',token,body:{client_request_id:randomUUID(),items:[{medicine_id:1,quantity:1}],payment_method:'cash',cash_received:true,amount_paid:70,expected_total:70,branch_id:1}})).status,409);
    assert.doesNotMatch(JSON.stringify(f.sql.prepare('SELECT * FROM pharmacy_retail_intents').all()),/fixture-only@example|synthetic_checkout/);
    assert.equal((await f.req('/retail/initialize',{method:'POST',body:b,token})).status,200);assert.equal(p.calls.filter(c=>c==='initialize').length,1);
    assert.equal((await f.req('/retail/initialize',{method:'POST',body:request(),token})).status,409);
    assert.equal((await f.req('/retail/status/'+ref,{token:other})).status,404);
    assert.equal((await f.req('/retail/verify/'+ref,{method:'POST',body:{status:'success'},token:other})).status,404);
    p.status='success';
    for(const override of [{amount:1},{currency:'USD'},{domain:'test'},{channel:'card'},{integration:98766},{metadata:{retail_proof:'bad'}},{customer:{email:'other@example.invalid'}},{subaccount:{id:1}},{id:0}]){
      p.overrides=override;r=await f.req('/retail/webhook',event(ref));assert.equal(r.status,503,JSON.stringify(override));assert.equal(f.n('sales'),0);
    }
    p.overrides={};
    assert.equal((await f.req('/retail/webhook',event(ref,{secret:'wrong'}))).status,401);
    assert.equal((await f.req('/retail/webhook',event(ref,{timestamp:1}))).status,401);
    assert.equal((await f.req('/retail/webhook',{...event(ref),headers:{'x-paystack-signature':'0'.repeat(128)}})).status,401);
    assert.equal((await f.req('/retail/webhook',event(ref))).status,200);
    assert.equal((await f.req('/retail/webhook',event(ref))).status,200);
    v=await (await f.req('/retail/status/'+ref,{token})).json();assert.equal(v.status,'completed');assert.equal(v.receipt.provider_verified,true);assert.equal(v.receipt.total_amount,70);assert.equal(v.receipt.payment_method,'mpesa');
    assert.equal(f.n('sales'),1);assert.equal(f.n('payments'),1);assert.equal(f.stock(),4);assert.equal(f.n('sale_items'),1);
    assert.equal((await f.req('/retail/initialize',{method:'POST',body:request(),token})).status,409); // unacknowledged receipt
    assert.equal((await f.req('/retail/ack/'+ref,{method:'POST',body:{},token})).status,200);
    assert.equal((await (await f.req('/retail/current',{token})).json()).pending,false);
  }finally{f.close()}
});
test('timeout creates one uncertain reference, no retry; manager releases only verified non-success; late success is manual review',async t=>{
  const p=fakeProvider(t),f=await fixture();try{
    const token=await f.login('cashier-test'),admin=await f.login('owner-test');p.timeout=true;const b=request({payment_method:'card'});
    let r=await f.req('/retail/initialize',{method:'POST',body:b,token});const v=await r.json();assert.equal(v.status,'uncertain');assert.equal(v.checkout_url,null);
    const ref=v.reference;assert.equal(f.stock(),4);assert.equal((await f.req('/retail/initialize',{method:'POST',body:b,token})).status,200);assert.equal(p.calls.filter(c=>c==='initialize').length,1);
    assert.equal((await f.req('/retail/release/'+ref,{method:'POST',body:{confirm_release:true},token})).status,403);
    assert.equal((await f.req('/retail/release/'+ref,{method:'POST',body:{confirm_release:true},token:admin})).status,409);
    p.status='failed';
    assert.equal((await f.req('/retail/release/'+ref,{method:'POST',body:{confirm_release:true},token:admin})).status,200);assert.equal(f.stock(),5);
    assert.equal((await f.req('/retail/release/'+ref,{method:'POST',body:{confirm_release:true},token:admin})).status,409);assert.equal(f.stock(),5);
    p.status='success';assert.equal((await f.req('/retail/webhook',event(ref))).status,200);
    assert.equal((await (await f.req('/retail/status/'+ref,{token})).json()).status,'late_paid_review');assert.equal(f.n('sales'),0);assert.equal(f.stock(),5);
  }finally{f.close()}
});
test('malicious hosted URL, batch clinical change after reserve, paid intent cannot release or record fictitious sale',async t=>{
  const p=fakeProvider(t),f=await fixture();try{
    const token=await f.login('cashier-test'),admin=await f.login('owner-test');p.initializeUrl='https://checkout.paystack.com.evil.invalid/synthetic_checkout';
    const r=await f.req('/retail/initialize',{method:'POST',body:request(),token});const v=await r.json();assert.equal(v.status,'uncertain');assert.equal(v.checkout_url,null);
    f.sql.exec('UPDATE medicines SET controlled_drug=1 WHERE id=1');p.status='success';
    assert.equal((await f.req('/retail/webhook',event(v.reference))).status,503);
    assert.equal((await (await f.req('/retail/status/'+v.reference,{token})).json()).status,'paid_review');
    assert.equal(f.n('sales'),0);assert.equal(f.n('payments'),0);assert.equal(f.stock(),4);
    assert.equal((await f.req('/retail/release/'+v.reference,{method:'POST',body:{confirm_release:true},token:admin})).status,409);
  }finally{f.close()}
});
test('card checkout completes only through the authenticated manual verify route and same receipt survives replay',async t=>{
  const p=fakeProvider(t),f=await fixture();try{
    const token=await f.login('cashier-test');const b=request({payment_method:'card'});
    let r=await f.req('/retail/initialize',{method:'POST',body:b,token});const v=await r.json();assert.equal(v.status,'pending');assert.equal(v.receipt,null);assert.equal(f.n('sales'),0);
    assert.equal((await f.req('/retail/verify/'+v.reference,{method:'POST',body:{status:'success'},token})).status,200);
    assert.equal(f.n('sales'),0);
    f.sql.exec('UPDATE pharmacy_retail_intents SET last_verify_at=0');p.status='success';
    r=await f.req('/retail/verify/'+v.reference,{method:'POST',body:{},token});const done=await r.json();assert.equal(done.status,'completed');assert.equal(done.receipt.payment_method,'card');assert.equal(done.receipt.provider_verified,true);
    r=await f.req('/retail/verify/'+v.reference,{method:'POST',body:{},token});assert.equal((await r.json()).receipt.invoice_number,done.receipt.invoice_number);
    assert.equal(f.n('sales'),1);assert.equal(f.n('payments'),1);assert.equal(f.stock(),4);
  }finally{f.close()}
});

test('DHA journal failure rolls back retail reservation before provider and verified settlement before receipt',async t=>{
 const p=fakeProvider(t),f=await fixture();
 try{
  const token=await f.login('cashier-test');
  f.sql.exec("CREATE TRIGGER fixture_block_retail_audit BEFORE INSERT ON pharmacy_dha_audit_events WHEN NEW.phase='mutation' AND NEW.action='retail.reserve' BEGIN SELECT RAISE(ABORT,'fixture audit failure'); END");
  const first=await f.req('/retail/initialize',{method:'POST',token,body:request()});
  assert.ok([409,503].includes(first.status));assert.equal(p.calls.length,0);assert.equal(f.stock(),5);assert.equal(f.n('pharmacy_retail_intents'),0);
  f.sql.exec('DROP TRIGGER fixture_block_retail_audit');
  const ready=await f.req('/retail/initialize',{method:'POST',token,body:request()});assert.equal(ready.status,201);const pending=await ready.json();assert.equal(pending.status,'pending');
  assert.equal(p.calls.filter(c=>c==='initialize').length,1);assert.equal(f.stock(),4);assert.equal(f.n('sales'),0);
  p.status='success';
  f.sql.exec("CREATE TRIGGER fixture_block_retail_audit BEFORE INSERT ON pharmacy_dha_audit_events WHEN NEW.phase='mutation' AND NEW.action='retail.settle' BEGIN SELECT RAISE(ABORT,'fixture audit failure'); END");
  assert.equal((await f.req('/retail/webhook',event(pending.reference))).status,503);
  assert.equal(f.n('pharmacy_retail_settlements'),0);assert.equal(f.n('sales'),0);assert.equal(f.n('payments'),0);assert.equal(f.stock(),4);
  f.sql.exec('DROP TRIGGER fixture_block_retail_audit');
  assert.equal((await f.req('/retail/webhook',event(pending.reference))).status,200);
  assert.equal(f.n('sales'),1);assert.equal(f.n('payments'),1);
  const audit=f.sql.prepare("SELECT actor_kind,actor_role,action FROM pharmacy_dha_audit_events WHERE action='retail.settle' AND phase='mutation'").all();
  assert.deepEqual(audit.map(x=>({...x})),[{actor_kind:'service',actor_role:'payment-signature-verified',action:'retail.settle'}]);
 }finally{f.close();}
});
