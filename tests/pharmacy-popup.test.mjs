import test from "node:test";
import assert from "node:assert/strict";
import {randomBytes,createHmac,randomUUID} from "node:crypto";
import {mkdtempSync,rmSync} from "node:fs";
import {join} from "node:path";
import {tmpdir} from "node:os";
import {spawn} from "node:child_process";
import {once} from "node:events";
import {DatabaseSync} from "node:sqlite";
import {pathToFileURL} from "node:url";
import {createSavedPopupController} from "../staging/pharmacy/popup-controller.mjs";
import {openStore} from "../staging/pharmacy/store.mjs";
const fakeRef="hzb-test-"+randomUUID(),fixtureCode="fixture_"+randomBytes(20).toString("hex");
test("Popup controller only resumes the same backend-issued code; close/success are advisory, no automatic retry or redirect",async()=>{
 const base={mode:"test",product:"pharmacy-pos",productionEntitlement:false,ownerMayResume:true,popupAvailable:true,reference:fakeRef,accessCode:fixtureCode};
 let answer=base,calls=0,opened=0,captured,notice=[],callbacks;
 const ctl=createSavedPopupController({getResume:async ref=>{calls++;assert.equal(ref,fakeRef);return answer;},
  createPopup:opts=>{callbacks=opts;return {resumeTransaction(...args){opened++;captured=args;}};},notice:v=>notice.push(v)});
 for(const invalid of [{ownerMayResume:false},{popupAvailable:false},{reference:"hzb-test-"+randomUUID()},{accessCode:"sk_test_123456789"},{accessCode:null},{productionEntitlement:true},{mode:"live"}]){
  answer={...base,...invalid};assert.equal(await ctl.open(fakeRef),false);
 }
 assert.equal(opened,0);answer=base;assert.equal(await ctl.open(fakeRef),true);assert.deepEqual(captured,[fixtureCode]);
 assert.equal(await ctl.open(fakeRef),false);assert.equal(opened,1);
 callbacks.onClose();assert.match(notice.at(-1),/No payment presumed/);assert.equal(await ctl.open(fakeRef),true);
 callbacks.onSignal({reference:"forged",status:"success"});assert.match(notice.at(-1),/not payment confirmation/);
 assert.equal(opened,2);assert.equal(calls,9);
 const fail=createSavedPopupController({getResume:async()=>base,createPopup:()=>{throw Error("SDK missing");},notice:v=>notice.push(v)});
 assert.equal(await fail.open(fakeRef),false);assert.match(notice.at(-1),/No automatic checkout/);
});
const candidate=process.env.PHARMACY_POPUP_TEST_DIR;
test("actual central Popup Worker through target private stage: encrypted code, exact owner-only access, close/recover, manual fallback, no duplicate/replay",{skip:!candidate},async()=>{
 const dir=mkdtempSync(join(tmpdir(),"pharmacy-popup-target-"));
 const env={...process.env,PHARMACY_STAGE_MODE:"synthetic",PHARMACY_STAGE_DB:join(dir,"pharmacy-stage.sqlite"),PHARMACY_STAGE_PORT:"0",PHARMACY_STAGE_BILLING_MODE:"central-popup-fixture",PHARMACY_STAGE_CENTRAL_CANDIDATE_DIR:candidate};
 const pwA=randomBytes(24).toString("hex"),pwB=randomBytes(24).toString("hex"),pwS=randomBytes(24).toString("hex");
 const store=openStore(env);store.provision("demo-a","owner","owner-a@example.com",pwA);store.provision("demo-b","owner","owner-b@example.com",pwB);store.provision("demo-a","staff","staff-a@example.com",pwS);
 const actorId=store.db.prepare("SELECT id FROM account WHERE email='owner-a@example.com'").get().id;store.db.close();
 let child,origin;
 async function start(port="0",extra={}){
  child=spawn(process.execPath,["staging/pharmacy/server.mjs"],{env:{...env,PHARMACY_STAGE_PORT:port,...extra},stdio:["ignore","pipe","pipe"]});
  origin=await new Promise((resolve,reject)=>{
   const timer=setTimeout(()=>reject(Error("Popup stage startup timeout")),10000);let stdout="",stderr="";
   child.stdout.on("data",b=>{stdout+=b;const m=/READY (http:\/\/127\.0\.0\.1:\d+)/.exec(stdout);if(m){clearTimeout(timer);resolve(m[1]);}});
   child.stderr.on("data",b=>{stderr+=b;});child.once("exit",()=>{clearTimeout(timer);reject(Error("Stage startup failed "+stderr));});
  });
 }
 async function stop(){if(child&&child.exitCode===null){child.kill("SIGTERM");await once(child,"exit");}}
 const get=(path,cookie)=>fetch(origin+path,{redirect:"manual",headers:cookie?{Cookie:cookie}:{}});
 const post=(path,body,cookie,override={})=>fetch(origin+path,{method:"POST",redirect:"manual",headers:{Origin:origin,...(cookie?{Cookie:cookie}:{}),...override},body:new URLSearchParams(body)});
 async function login(email,password){const r=await post("/login",{email,password});assert.equal(r.status,303);const cookie=r.headers.get("set-cookie").split(";")[0];const html=await (await get("/",cookie)).text();return {cookie,csrf:/name="csrf" value="([a-f0-9]{64})"/.exec(html)[1]};}
 const dbFile=join(dir,"pharmacy-central-popup-stage.sqlite");
 async function withWorker(callback){
  const sqlite=new DatabaseSync(dbFile);
  try{
   const {createHandler}=await import(pathToFileURL(join(candidate,"src/worker.mjs")).href);
   const {mintTestAssertion}=await import(pathToFileURL(join(candidate,"src/auth.mjs")).href);
   const meta=key=>sqlite.prepare("SELECT value FROM fixture_meta WHERE key=?").get(key).value;
   const DB={prepare(sql){return {bind(...vals){const stmt=sqlite.prepare(sql);return {async first(){return stmt.get(...vals)??null;},async run(){return stmt.run(...vals);}};}};}};
   const providerKey=meta("mock_provider_key"),cfg={DB,BILLING_MODE:"test",ALLOW_TEST_CHECKOUT:"1",ALLOW_LIVE_PAYMENTS:"0",PUBLISH_APPROVED_PRICES:"0",BILLING_TEST_PRODUCTS:"pharmacy-pos,nexus-pos",BILLING_CALLBACK_ORIGIN:"https://billing.example.test",PAYSTACK_TEST_SECRET_KEY:providerKey,PAYSTACK_WEBHOOK_MODE:"legacy-test",ALLOW_TEST_POPUP:"1",PAYSTACK_TEST_POPUP_ENCRYPTION_KEY:meta("popup_encryption_key"),PHARMACY_ASSERTION_KEY:meta("PHARMACY_ASSERTION_KEY"),NEXUS_ASSERTION_KEY:meta("NEXUS_ASSERTION_KEY")};
   const handler=createHandler({providerFetch:()=>{throw Error("No provider calls expected for access checks and verified replay");}});
   const req=async(product,action,actor,body={})=>{
    const bearer=await mintTestAssertion({product,tenant:"test-demo-a",actor,email:"owner-a@example.com",secret:product==="pharmacy-pos"?cfg.PHARMACY_ASSERTION_KEY:cfg.NEXUS_ASSERTION_KEY});
    return handler(new Request("https://billing.example.test/v1/products/"+product+"/"+action,{method:"POST",headers:{authorization:"Bearer "+bearer,"content-type":"application/json"},body:JSON.stringify(body)}),cfg);
   };
   return await callback({sqlite,handler,cfg,providerKey,req});
  }finally{sqlite.close();}
 }
 try{
  await start();const a=await login("owner-a@example.com",pwA),b=await login("owner-b@example.com",pwB),s=await login("staff-a@example.com",pwS);
  assert.equal((await get("/billing",s.cookie)).status,403);
  assert.equal((await post("/billing/central/start",{csrf:a.csrf,ownerPassword:pwA,channel:"mobile_money"},a.cookie)).headers.get("location"),"/billing");
  let html=await (await get("/billing",a.cookie)).text();const ref=/Pending central reference: (hzb-test-[a-f0-9-]{36})/.exec(html)[1];
  assert.match(html,/Open simulated Popup/);assert.match(html,/Explicitly resume same-intent simulated redirect fallback/);
  assert.doesNotMatch(html,/https:\/\/checkout\.paystack\.com|fixture_[a-f0-9]{40}/);
  const route="/billing/central/popup",fields={csrf:a.csrf,reference:ref};
  assert.equal((await post(route,{...fields,accessCode:"client-code"},a.cookie)).status,400);
  assert.equal((await post(route,fields,a.cookie,{Origin:"https://evil.invalid"})).status,403);
  assert.equal((await post(route,{...fields,csrf:"wrong"},a.cookie)).status,403);
  assert.equal((await post(route,{csrf:b.csrf,reference:ref},b.cookie)).status,403);
  assert.equal((await post(route,{csrf:s.csrf,reference:ref},s.cookie)).status,403);
  const first=await post(route,fields,a.cookie);assert.equal(first.status,200);assert.match(first.headers.get("cache-control"),/no-store/);
  const resumed=await first.json(),code=resumed.accessCode;assert.match(code,/^fixture_[a-f0-9]{40}$/);assert.equal(resumed.reference,ref);assert.equal(resumed.productionEntitlement,false);
  assert.doesNotMatch(html,new RegExp(code));
  assert.equal((await get("/stage/popup-ui.mjs",s.cookie)).status,403);
  assert.equal((await get("/stage/popup-ui.mjs",a.cookie)).status,200);
  assert.match((await get("/billing",a.cookie)).headers.get("content-security-policy"),/script-src 'self'; connect-src 'self'; frame-src 'none'/);
  assert.equal((await post("/billing/central/fallback",fields,a.cookie)).status,400);
  assert.equal((await post("/billing/central/fallback",{...fields,notPaid:"yes"},a.cookie)).headers.get("location"),"/central/mock/checkout?reference="+ref);
  await withWorker(async({sqlite,req})=>{
   const row=sqlite.prepare("SELECT * FROM billing_intents").get();
   assert.ok(row.popup_access_envelope);assert.notEqual(row.popup_access_envelope,code);assert.ok(!row.popup_access_envelope.includes(code));assert.equal(row.actor,"test-"+actorId);
   const sameTenantDifferentActor=await req("pharmacy-pos","status","test-"+randomUUID());assert.equal(sameTenantDifferentActor.status,200);
   const view=await sameTenantDifferentActor.json();assert.equal(view.pending.reference,ref);assert.equal(view.pending.ownerMayResume,false);assert.equal(view.pending.popupAvailable,false);assert.equal(view.pending.accessCode,null);assert.equal(view.pending.checkoutUrl,null);
   const cross=await req("nexus-pos","verify","test-"+actorId,{reference:ref});assert.equal(cross.status,404);
   assert.equal(sqlite.prepare("SELECT count(*) n FROM fixture_provider").get().n,1);
  });
  // Closing/resuming does not initiate a new transaction. Simulate successful local provider but lost notification.
  assert.equal((await post(route,fields,a.cookie)).status,200);
  const signal=await post("/central/mock/popup-complete",{...fields,delivery:"lost"},a.cookie);assert.equal(signal.status,200);
  assert.deepEqual(await signal.json(),{received:true,reference:ref,productionEntitlement:false});
  html=await (await get("/billing",a.cookie)).text();assert.match(html,/Pending central reference/);assert.doesNotMatch(html,/Verified test receipt/);
  const port=new URL(origin).port;await stop();await start(port,{PHARMACY_STAGE_POPUP_NO_ACCESS_CODE:"1"});
  assert.equal((await (await post(route,fields,a.cookie)).json()).accessCode,code,"same encrypted code after restart");
  assert.equal((await post("/billing/central/check",fields,a.cookie)).status,303);
  assert.match(await (await get("/billing",a.cookie)).text(),/Verified test receipt/);
  assert.equal((await post(route,fields,a.cookie)).status,403);
  // Missing provider code for another owner enables redirect-only fallback, never new initialize on retry.
  assert.equal((await post("/billing/central/start",{csrf:b.csrf,ownerPassword:pwB,channel:"card"},b.cookie)).headers.get("location"),"/billing");
  const bHtml=await (await get("/billing",b.cookie)).text(),bRef=/Pending central reference: (hzb-test-[a-f0-9-]{36})/.exec(bHtml)[1];
  assert.doesNotMatch(bHtml,/Open simulated Popup/);assert.match(bHtml,/Explicitly resume same-intent simulated redirect fallback/);
  assert.equal((await post(route,{csrf:b.csrf,reference:bRef},b.cookie)).status,403);
  assert.equal((await post("/billing/central/fallback",{csrf:b.csrf,reference:bRef,notPaid:"yes"},b.cookie)).headers.get("location"),"/central/mock/checkout?reference="+bRef);
  await stop();await start(port,{PHARMACY_STAGE_POPUP_NO_ENCRYPTION_KEY:"1"});
  assert.equal((await get("/billing",a.cookie)).status,503);assert.equal((await post(route,fields,a.cookie)).status,403);
  await stop();
  await withWorker(async({sqlite,handler,cfg,providerKey})=>{
   const ledger=sqlite.prepare("SELECT * FROM payment_ledger").all(),a=sqlite.prepare("SELECT * FROM billing_intents WHERE reference=?").get(ref);
   assert.equal(ledger.length,1);assert.equal(ledger[0].amount_minor,50000);assert.equal(a.popup_access_envelope,null);assert.equal(a.checkout_url,null);
   assert.equal(sqlite.prepare("SELECT count(*) n FROM fixture_provider").get().n,2);
   const prior=sqlite.prepare("SELECT paid_until FROM test_access WHERE product='pharmacy-pos' AND account='test-demo-a'").get().paid_until;
   const body=JSON.stringify({event:"charge.success",data:{reference:ref}}),signature=createHmac("sha512",providerKey).update(body).digest("hex");
   for(const [sig,expected] of [["0".repeat(128),401],[signature,200],[signature,200]]){
    const r=await handler(new Request("https://billing.example.test/webhooks/paystack",{method:"POST",body,headers:{"x-paystack-signature":sig}}),cfg);assert.equal(r.status,expected);
   }
   assert.equal(sqlite.prepare("SELECT count(*) n FROM payment_ledger").get().n,1);assert.equal(sqlite.prepare("SELECT paid_until FROM test_access WHERE product='pharmacy-pos' AND account='test-demo-a'").get().paid_until,prior);
  });
 }finally{await stop();rmSync(dir,{recursive:true,force:true});}
});
