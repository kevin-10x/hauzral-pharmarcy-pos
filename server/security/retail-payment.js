import { json } from '../utils/d1.js';
import { auditedBatch,auditedWrite,auditVerifiedPaymentNotification } from './dha-audit.js';
import { hmac, row, rows, stmt, write } from './session.js';

const UUID=/^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/;
const REF=/^hp-retail-[a-f0-9]{32}$/;
const MAX=100000000;
const now=()=>Math.floor(Date.now()/1000);
const num=n=>Number.isSafeInteger(n)&&n>0;
const money=n=>typeof n==='number'&&Number.isFinite(n)&&n>=0&&n<=MAX/100?Math.round(n*100):null;
const email=v=>typeof v==='string'&&v.length<=254&&/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(v.trim())?v.trim().toLowerCase():null;
const unavailable=()=>json({error:'Merchant payment processing is unavailable. No payment initiated or confirmed.',payment_confirmed:false},503);
const hex=b=>Array.from(new Uint8Array(b),n=>n.toString(16).padStart(2,'0')).join('');
const unhex=s=>new Uint8Array(s.match(/../g).map(x=>parseInt(x,16)));
const utf8=new TextEncoder();
const bytesEqual=(a,b)=>{if(a.length!==b.length)return false;let d=0;for(let i=0;i<a.length;i++)d|=a[i]^b[i];return d===0;};
export async function retailKeyBinding(c,merchant,key,webhook){return hmac(c.secret,JSON.stringify(['retail-merchant-v1',c.id,merchant,key,webhook]));}
export async function retailConfig(c,env){
  const secret=env?.PHARMACY_RETAIL_PAYSTACK_SECRET,webhook=env?.PHARMACY_RETAIL_WEBHOOK_SECRET,merchant=env?.PHARMACY_RETAIL_MERCHANT_ID,origin=env?.PHARMACY_RETAIL_ORIGIN;
  if(!c||env?.PHARMACY_RETAIL_ENABLED!=='true'||typeof secret!=='string'||!/^sk_live_[A-Za-z0-9]{20,128}$/.test(secret)
    ||typeof webhook!=='string'||!/^whsec_[A-Za-z0-9_-]{16,256}$/.test(webhook)||typeof merchant!=='string'||!/^\d{1,20}$/.test(merchant)||typeof origin!=='string')return null;
  try{
    const url=new URL(origin);
    if(url.protocol!=='https:'||url.origin!==origin||url.username||url.password)return null;
    const a=await row(c.db,'SELECT * FROM pharmacy_retail_account WHERE installation_id=? AND enabled=1',[c.id]);
    if(!a||a.merchant_id!==merchant||a.key_binding!==await retailKeyBinding(c,merchant,secret,webhook))return null;
    return {secret,webhook,merchant,origin};
  }catch{return null;}
}
function hostedUrl(s){
  try{const u=new URL(s);return u.protocol==='https:'&&u.hostname==='checkout.paystack.com'&&!u.username&&!u.password&&!u.port&&/^\/[A-Za-z0-9_-]{4,200}$/.test(u.pathname)&&!u.search&&!u.hash?u.href:null;}catch{return null;}
}
async function aesKey(c){return crypto.subtle.importKey('raw',unhex(c.secret),{name:'AES-GCM'},false,['encrypt','decrypt']);}
async function encryptUrl(c,id,url){
  const iv=crypto.getRandomValues(new Uint8Array(12));
  const out=await crypto.subtle.encrypt({name:'AES-GCM',iv,additionalData:utf8.encode('retail-url:'+c.id+':'+id)},await aesKey(c),utf8.encode(url));
  return hex(iv)+'.'+hex(out);
}
async function decryptUrl(c,id,s){
  try{const [iv,data]=s.split('.');const out=await crypto.subtle.decrypt({name:'AES-GCM',iv:unhex(iv),additionalData:utf8.encode('retail-url:'+c.id+':'+id)},await aesKey(c),unhex(data));return hostedUrl(new TextDecoder().decode(out));}catch{return null;}
}
async function api(r,path,body){
  try{
    const resp=await fetch('https://api.paystack.co'+path,{method:body?'POST':'GET',redirect:'manual',signal:AbortSignal.timeout(12000),
      headers:{Authorization:'Bearer '+r.secret,'Content-Type':'application/json','Cache-Control':'no-store'},...(body?{body:JSON.stringify(body)}:{})});
    if(!resp.ok)return null;
    const o=await resp.json();return o?.status===true&&o.data&&typeof o.data==='object'?o.data:null;
  }catch{return null;}
}
async function receipt(c,i){
  if(!i.sale_id||!['completed','reconciliation_required'].includes(i.status))return null;
  const p=await row(c.db,`SELECT s.* FROM sales s JOIN pharmacy_retail_settlements x ON x.intent_id=? WHERE s.id=? AND s.status='completed' AND s.total_amount=x.amount_minor/100.0 AND s.payment_method IN ('mpesa','card')`,[i.id,i.sale_id]);
  if(!p)return null;
  const items=await rows(c.db,`SELECT si.medicine_id,m.brand_name,m.strength,si.quantity,si.unit_price,si.vat_rate,si.subtotal
    FROM sale_items si JOIN medicines m ON m.id=si.medicine_id WHERE si.sale_id=? ORDER BY si.id`,[p.id]);
  return {id:p.id,invoice_number:p.invoice_number,subtotal:p.subtotal,vat_amount:p.vat_amount,discount_amount:p.discount_amount,total_amount:p.total_amount,total:p.total_amount,amount_paid:p.amount_paid,change_amount:p.change_amount,payment_method:p.payment_method,payment_reference:i.id,items,created_at:p.created_at,status:'completed',provider_verified:true,reconciliation_required:i.status==='reconciliation_required'};
}
async function view(c,i,{includeUrl=true}={}){
  if(!i)return {pending:false};
  return {pending:!['completed','reconciliation_required','released','late_paid_review'].includes(i.status),reference:i.id,request_id:i.request_id,status:i.status,
    total:i.total_minor/100,payment_method:i.channel==='mobile_money'?'mpesa':'card',
    checkout_url:includeUrl&&i.status==='pending'&&i.checkout_cipher?await decryptUrl(c,i.id,i.checkout_cipher):null,
    receipt:await receipt(c,i)};
}
async function byRef(c,id){return await row(c.db,'SELECT * FROM pharmacy_retail_intents WHERE id=? AND installation_id=?',[id,c.id]);}
const ownerRef=(i,s)=>i&&i.user_id===s.id; // finance staff may view masked pending list; no checkout URL or payer data
async function matchDetails(c,r,i,data){
  if(!data||data.domain!=='live'||data.reference!==i.id||data.amount!==i.total_minor||data.currency!=='KES')return false;
  const e=email(data.customer?.email);if(!e||i.email_binding!==await hmac(c.secret,'retail-email:'+c.id+':'+e))return null;
  let meta=data.metadata;if(typeof meta==='string'){try{meta=JSON.parse(meta)}catch{return null;}}
  if(meta?.retail_proof!==i.proof||meta?.retail_flow!=='pharmacy-pos-v1'||i.merchant_id!==r.merchant)return null;
  // Authentication uses the enrolled dedicated merchant's key. No split/subaccount/plan/reusable charge is allowed.
  if((data.integration!=null&&String(data.integration)!==r.merchant)||(data.subaccount&&Object.keys(data.subaccount).length)||(data.split&&Object.keys(data.split).length)||data.plan)return null;
  return true;
}
async function verified(c,r,i,data){
  if(!await matchDetails(c,r,i,data)||data.status!=='success'||data.channel!==i.channel)return null;
  const pid=Number.isSafeInteger(data.id)&&data.id>0?String(data.id):typeof data.id==='string'&&/^[1-9][0-9]{0,19}$/.test(data.id)?data.id:null;
  const ts=Date.parse(data.paid_at);
  if(!pid||!Number.isFinite(ts)||ts<1000*(i.created_at-300)||ts>1000*(now()+300))return null;
  return {pid,paid:new Date(ts).toISOString()};
}
async function reconcile(c,r,i){
  if(['completed','reconciliation_required','late_paid_review'].includes(i.status))return true;
  const d=await api(r,'/transaction/verify/'+encodeURIComponent(i.id));
  const v=await verified(c,r,i,d);
  if(!v)return false;
  if(i.status==='released'){
    await auditedWrite(c,'retail.review','retail',i.id,stmt(c.db,"UPDATE pharmacy_retail_intents SET status='late_paid_review',provider_id=? WHERE id=? AND status='released'",[v.pid,i.id]));
    return true;
  }
  try{
    await auditedBatch(c,'retail.settle','retail',i.id,[stmt(c.db,'INSERT INTO pharmacy_retail_settlements(intent_id,provider_id,amount_minor,channel,paid_at,verified_at) VALUES(?,?,?,?,?,?)',[i.id,v.pid,i.total_minor,i.channel,v.paid,now()])]);
    return true;
  }catch{
    const fresh=await byRef(c,i.id);
    if(fresh?.status==='completed'&&fresh.provider_id===v.pid)return true;
    if(fresh?.status==='released'){
      await auditedWrite(c,'retail.review','retail',i.id,stmt(c.db,"UPDATE pharmacy_retail_intents SET status='late_paid_review',provider_id=? WHERE id=? AND status='released'",[v.pid,i.id]));
      return true;
    }
    // Confirmed provider payment but unsafe/incomplete fulfillment. No new charge or stock release; human review.
    try{
      await auditedWrite(c,'retail.review','retail',i.id,stmt(c.db,`UPDATE pharmacy_retail_intents SET status='paid_review',provider_id=?,checkout_cipher=NULL
        WHERE id=? AND status IN ('creating','pending','uncertain','paid_review') AND (provider_id IS NULL OR provider_id=?)`,[v.pid,i.id,v.pid]));
    }catch{}
    return false;
  }
}
async function begin(request,c,r,s){
  const b=await request.json().catch(()=>null);
  const payer=email(b?.payer_email),channel=b?.payment_method==='mpesa'?'mobile_money':b?.payment_method==='card'?'card':null;
  if(!payer||b?.payer_consent!==true||!channel||!UUID.test(b?.client_request_id||'')||!num(b?.branch_id)
    ||b.customer_id!=null||b.prescription_id!=null||b.loyalty_points_redeemed||b.payment_reference!==undefined||b.payment_confirmed!==undefined||b.amount_paid!==undefined||b.status!==undefined)
    return json({error:'Use a consented payer email, unlinked OTC cart and a valid checkout request. Provider results are server-controlled.'},400);
  const expected=money(b.expected_total),discount=money(b.discount??0),type=b.discount_type??'amount';
  if(expected===null||discount===null||!['amount','percent'].includes(type)||(type==='percent'&&discount>10000))return json({error:'Invalid amount.'},400);
  if(discount>0&&!['admin','manager'].includes(s.role))return json({error:'Manager must authorize a discount.'},403);
  if(!Array.isArray(b.items)||!b.items.length||b.items.length>40)return json({error:'Cart must contain 1–40 items.'},400);
  const merged=new Map();
  for(const x of b.items){if(!num(x.medicine_id)||!num(x.quantity)||x.quantity>10000)return json({error:'Invalid cart item.'},400);merged.set(x.medicine_id,(merged.get(x.medicine_id)||0)+x.quantity);}
  const items=Array.from(merged,([medicine_id,quantity])=>({medicine_id,quantity})).sort((a,b)=>a.medicine_id-b.medicine_id);
  if(items.some(x=>x.quantity>10000))return json({error:'Quantity too large.'},400);
  const branch=b.branch_id,eb=await hmac(c.secret,'retail-email:'+c.id+':'+payer);
  const fp=await hmac(c.secret,JSON.stringify({items,branch,expected,discount,type,channel,eb,merchant:r.merchant}));
  const prior=await row(c.db,'SELECT * FROM pharmacy_retail_intents WHERE user_id=? AND request_id=? AND installation_id=?',[s.id,b.client_request_id,c.id]);
  if(prior)return prior.fingerprint===fp?json(await view(c,prior)):json({error:'This reference belongs to a different cart.'},409);
  const active=await row(c.db,`SELECT * FROM pharmacy_retail_intents WHERE installation_id=? AND user_id=? AND (status IN ('creating','pending','uncertain','paid_review') OR (status='completed' AND acknowledged_at IS NULL))`,[c.id,s.id]);
  if(active)return json({error:'An unresolved payment exists. Recover it instead of starting another charge.',reference:active.id},409);
  if(!await row(c.db,'SELECT id FROM branches WHERE id=? AND is_active=1',[branch]))return json({error:'Branch unavailable.'},409);
  let subtotal=0;const lines=[];
  for(const x of items){
    const m=await row(c.db,'SELECT * FROM medicines WHERE id=?',[x.medicine_id]);
    if(!m||m.is_active!==1||m.prescription_required||m.controlled_drug)return json({error:'This checkout permits unlinked non-controlled OTC items only.'},409);
    const batches=await rows(c.db,`SELECT id,quantity,selling_price FROM batches WHERE medicine_id=? AND branch_id=? AND status='active' AND quantity>0 AND expiry_date>=date('now') ORDER BY expiry_date,id LIMIT 50`,[x.medicine_id,branch]);
    let need=x.quantity;
    for(const batch of batches){
      if(!need)break;
      const q=Math.min(need,batch.quantity),price=money(batch.selling_price>0?batch.selling_price:m.default_selling_price),vat=Math.round(Number(m.vat_rate)*100);
      if(!num(q)||!price||!Number.isSafeInteger(vat)||vat<0||vat>10000||subtotal+q*price>MAX)return json({error:'Invalid stock pricing.'},409);
      subtotal+=q*price;lines.push({mid:x.medicine_id,bid:batch.id,q,price,vat,line:q*price});need-=q;
    }
    if(need)return json({error:'Insufficient unexpired branch stock.'},409);
  }
  if(lines.length>60)return json({error:'Too many stock batches.'},400);
  const d=type==='percent'?Math.round(subtotal*discount/10000):discount;
  if(d>subtotal)return json({error:'Invalid discount.'},400);
  let allocated=0,running=0,tax=0;
  for(let n=0;n<lines.length;n++){const l=lines[n];running+=l.line;const cum=n===lines.length-1?d:Math.round(d*running/subtotal);l.discount=cum-allocated;allocated=cum;l.tax=Math.round((l.line-l.discount)*l.vat/10000);tax+=l.tax;}
  const total=subtotal-d+tax;
  if(total<=0||total!==expected||total>MAX)return json({error:'Server total differs or is invalid. Refresh before checkout.'},409);
  const id='hp-retail-'+crypto.randomUUID().replaceAll('-',''),invoice='HPR-'+crypto.randomUUID(),proof=await hmac(c.secret,JSON.stringify(['retail-v1',c.id,r.merchant,id,total,channel,eb]));
  try{
    await auditedBatch(c,'retail.reserve','retail',id,[
      stmt(c.db,`INSERT INTO pharmacy_retail_intents(id,installation_id,merchant_id,user_id,request_id,fingerprint,email_binding,proof,branch_id,channel,invoice,subtotal_minor,discount_minor,tax_minor,total_minor,status,created_at)
        VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,'creating',?)`,[id,c.id,r.merchant,s.id,b.client_request_id,fp,eb,proof,branch,channel,invoice,subtotal,d,tax,total,now()]),
      ...lines.map(l=>stmt(c.db,`INSERT INTO pharmacy_retail_claims(intent_id,batch_id,medicine_id,branch_id,quantity,unit_price_minor,vat_basis_points,discount_minor,tax_minor) VALUES(?,?,?,?,?,?,?,?,?)`,[id,l.bid,l.mid,branch,l.q,l.price,l.vat,l.discount,l.tax])),
      stmt(c.db,'INSERT INTO pharmacy_security_audit(user_id,event,occurred_at) VALUES(?,?,?)',[s.id,'retail_stock_reserved',now()])
    ]);
  }catch{
    const dup=await row(c.db,'SELECT * FROM pharmacy_retail_intents WHERE user_id=? AND request_id=? AND installation_id=?',[s.id,b.client_request_id,c.id]);
    if(dup&&dup.fingerprint===fp)return json(await view(c,dup));
    return json({error:'Checkout reservation could not be confirmed. Check current payment before retrying.'},409);
  }
  // Reserve exactly once before making a single provider request. A timeout is ambiguous; no retry or fabricated success.
  // No clinical/product/patient identity, card, PIN, OTP, extra account or split details are sent.
  const out=await api(r,'/transaction/initialize',{email:payer,amount:total,currency:'KES',reference:id,channels:[channel],
    callback_url:r.origin+'/payment-return',metadata:JSON.stringify({retail_proof:proof,retail_flow:'pharmacy-pos-v1'})});
  const url=out?.reference===id&&hostedUrl(out.authorization_url);
  if(url){
    await auditedWrite(c,'retail.initialized','retail',id,stmt(c.db,`UPDATE pharmacy_retail_intents SET status='pending',checkout_cipher=? WHERE id=? AND status='creating'`,[await encryptUrl(c,id,url),id]));
  }else{
    await auditedWrite(c,'retail.uncertain','retail',id,stmt(c.db,`UPDATE pharmacy_retail_intents SET status='uncertain' WHERE id=? AND status='creating'`,[id]));
  }
  return json(await view(c,await byRef(c,id)),201);
}
export async function retailApi(request,c,env,s,path){
  const r=await retailConfig(c,env);
  if(!r)return unavailable();
  if(new URL(request.url).origin!==r.origin)return unavailable();
  if(request.method==='POST'&&path==='/initialize')return begin(request,c,r,s);
  if(request.method==='GET'&&path==='/current'){
    const i=await row(c.db,`SELECT * FROM pharmacy_retail_intents WHERE installation_id=? AND user_id=? AND (status IN ('creating','pending','uncertain','paid_review') OR (status='completed' AND acknowledged_at IS NULL)) ORDER BY created_at DESC LIMIT 1`,[c.id,s.id]);
    return json(await view(c,i));
  }
  if(request.method==='GET'&&path==='/reconciliation'&&['admin','manager'].includes(s.role)){
    return json(await rows(c.db,`SELECT id AS reference,status,total_minor,channel,created_at,provider_id FROM pharmacy_retail_intents
      WHERE installation_id=? AND status IN ('creating','pending','uncertain','paid_review','reconciliation_required','late_paid_review') ORDER BY created_at LIMIT 100`,[c.id]));
  }
  const parts=path.split('/').filter(Boolean);
  if(parts.length===2&&['status','verify','ack','release'].includes(parts[0])&&REF.test(parts[1])){
    let i=await byRef(c,parts[1]);
    if(!i)return json({error:'Payment reference not found.'},404);
    if(request.method==='POST'&&parts[0]==='release'){
      if(!['admin','manager'].includes(s.role))return json({error:'Manager authorization required.'},403);
      const b=await request.json().catch(()=>null);
      if(b?.confirm_release!==true||!['creating','pending','uncertain'].includes(i.status))return json({error:'Reservation is not eligible for release.'},409);
      const d=await api(r,'/transaction/verify/'+encodeURIComponent(i.id));
      if(!await matchDetails(c,r,i,d)||!['failed','abandoned','reversed'].includes(d.status))return json({error:'Provider did not verify a failed, abandoned, or reversed transaction. Keep stock reserved.'},409);
      try{await auditedBatch(c,'retail.release','retail',i.id,[stmt(c.db,'INSERT INTO pharmacy_retail_releases(intent_id,manager_id,verified_status,released_at) VALUES(?,?,?,?)',[i.id,s.id,d.status,now()])]);}
      catch{return json({error:'Release failed or state changed. Recheck this reference.'},409);}
      return json({released:true,reference:i.id});
    }
    if(!ownerRef(i,s))return json({error:'Payment reference not found.'},404);
    if(request.method==='POST'&&parts[0]==='ack'){
      await auditedWrite(c,'retail.acknowledge','retail',i.id,stmt(c.db,"UPDATE pharmacy_retail_intents SET acknowledged_at=? WHERE id=? AND status='completed' AND sale_id IS NOT NULL",[now(),i.id]));
      return json(await view(c,await byRef(c,i.id)));
    }
    if(request.method==='GET'&&parts[0]==='status')return json(await view(c,i));
    if(request.method==='POST'&&parts[0]==='verify'){
      const slot=await auditedWrite(c,'retail.verify_slot','retail',i.id,stmt(c.db,'UPDATE pharmacy_retail_intents SET last_verify_at=? WHERE id=? AND last_verify_at<=?',[now(),i.id,now()-4]));
      if(Number(slot?.meta?.changes)>0)await reconcile(c,r,i);
      i=await byRef(c,i.id);
      return json(await view(c,i));
    }
  }
  return json({error:'Retail payment route unavailable.'},404);
}
export async function validWebhook(request,secret,raw){
  const h=request.headers.get('paystack-signature');
  if(!h||h.length>2048)return false;
  let t=null;const sig=[];
  for(const v of h.split(',')){const n=v.indexOf('=');if(n<0)continue;const k=v.slice(0,n).trim(),d=v.slice(n+1).trim();
    if(k==='t'){if(t!==null||!/^\d{1,12}$/.test(d))return false;t=Number(d);}
    else if(k==='v1'){const m=/^whk_[\w-]{1,200}:([0-9a-f]{128})$/.exec(d);if(m)sig.push(unhex(m[1]));}
  }
  if(t===null||Math.abs(now()-t)>300||!sig.length)return false;
  const p=utf8.encode(t+'.'),input=new Uint8Array(p.length+raw.byteLength);input.set(p);input.set(new Uint8Array(raw),p.length);
  const key=await crypto.subtle.importKey('raw',utf8.encode(secret),{name:'HMAC',hash:'SHA-512'},false,['sign']);
  const digest=new Uint8Array(await crypto.subtle.sign('HMAC',key,input));
  return sig.some(s=>bytesEqual(s,digest));
}
export async function retailWebhook(request,c,env){
  const r=await retailConfig(c,env);if(!r||new URL(request.url).origin!==r.origin)return unavailable();
  const raw=await request.arrayBuffer();if(raw.byteLength>262144)return json({error:'Request too large.'},413);
  if(!await validWebhook(request,r.webhook,raw))return json({error:'Invalid webhook signature.'},401);
  auditVerifiedPaymentNotification(c.audit);
  let e;try{e=JSON.parse(new TextDecoder().decode(raw));}catch{return json({error:'Invalid webhook body.'},400);}
  if(e?.event?.startsWith('refund.')||e?.event?.startsWith('charge.dispute.')){
    const ref=e?.data?.transaction_reference??e?.data?.transaction?.reference;
    const eventDomain=e?.data?.domain??e?.data?.transaction?.domain,eventMerchant=e?.data?.integration??e?.data?.transaction?.integration;
    if(REF.test(ref||'')&&(eventDomain==null||eventDomain==='live')&&(eventMerchant==null||String(eventMerchant)===r.merchant)){
      // Flag only; no refunds, stock changes or negative accounting writes are made by webhook.
      await auditedWrite(c,'retail.review','retail',ref,stmt(c.db,"UPDATE pharmacy_retail_intents SET status='reconciliation_required' WHERE id=? AND installation_id=? AND merchant_id=? AND status='completed'",[ref,c.id,r.merchant]));
    }
    return json({received:true});
  }
  if(e?.event!=='charge.success')return json({received:true});
  if(!REF.test(e?.data?.reference||''))return json({received:true});
  const i=await byRef(c,e.data.reference);if(!i||i.merchant_id!==r.merchant)return json({received:true});
  // The signed event is only a notification; the merchant-authenticated verify API is authoritative.
  if(await reconcile(c,r,i))return json({received:true});
  return json({error:'Verification or fulfillment pending; retry this event.'},503);
}
