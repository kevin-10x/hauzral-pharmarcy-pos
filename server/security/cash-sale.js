import { json } from '../utils/d1.js';
import { auditedBatch } from './dha-audit.js';
import { hmac, row, rows, stmt } from './session.js';
const UUID=/^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/;
const MAX=100000000;
const num=(n)=>Number.isSafeInteger(n)&&n>0;
const money=n=>typeof n==='number'&&Number.isFinite(n)&&n>=0&&n<=MAX/100?Math.round(n*100):null;
const paymentUnavailable=()=>json({error:'This payment method is not connected. No payment prompt was sent, no payment confirmed, and no sale was recorded.',payment_status:'unavailable',provider_prompt_sent:false,payment_confirmed:false,sale_recorded:false},503);
async function receipt(c,s,id){
  const p=await row(c.db,`SELECT i.sale_id,i.invoice,s.subtotal,s.vat_amount,s.discount_amount,s.total_amount,s.amount_paid,s.change_amount,s.payment_method,s.created_at
      FROM pharmacy_cash_intents i JOIN sales s ON s.id=i.sale_id
      WHERE i.user_id=? AND i.request_id=? AND s.status='completed' AND s.payment_method='cash'`,[s.id,id]);
  if(!p)return null;
  const items=await rows(c.db,`SELECT si.medicine_id,m.brand_name,m.generic_name,m.strength,si.quantity,si.unit_price,si.vat_rate,si.subtotal
      FROM sale_items si JOIN medicines m ON m.id=si.medicine_id WHERE si.sale_id=? ORDER BY si.id`,[p.sale_id]);
  return {id:p.sale_id,invoice_number:p.invoice,subtotal:p.subtotal,vat_amount:p.vat_amount,discount_amount:p.discount_amount,total_amount:p.total_amount,total:p.total_amount,amount_paid:p.amount_paid,change_amount:p.change_amount,payment_method:'cash',payment_reference:'CASH-'+p.invoice,items,created_at:p.created_at,status:'completed'};
}
export async function cashReceipt(request,c,s,id){
  if(!UUID.test(id||''))return json({error:'Invalid sale reference.'},400);
  const r=await receipt(c,s,id);
  return r?json(r):json({error:'No verified receipt for this reference. If interrupted, check again before starting another sale.'},404);
}
export async function cashSale(request,c,s){
  const b=await request.json().catch(()=>null);
  if(!b||typeof b!=='object')return json({error:'Invalid sale request.'},400);
  if(b.payment_method!=='cash')return paymentUnavailable();
  // No fake payment references, clinical fulfilment, patient information or external payment state.
  if(b.prescription_id!=null||b.customer_id!=null)return json({error:'Linked patient or prescription sales require the separate clinical workflow review. No sale was recorded.'},409);
  if(b.payment_confirmed!==undefined||b.payment_reference!==undefined||b.status!==undefined)return json({error:'Payment result fields are server controlled.'},400);
  if(b.loyalty_points_redeemed)return json({error:'Loyalty redemption is not enabled.'},409);
  if(b.cash_received!==true)return json({error:'Confirm that physical cash has been received.'},400);
  const id=b.client_request_id;
  if(!UUID.test(id||''))return json({error:'Missing valid sale reference.'},400);
  if(!Array.isArray(b.items)||b.items.length<1||b.items.length>40)return json({error:'Cart must contain 1–40 items.'},400);
  const tender=money(b.amount_paid),expected=money(b.expected_total),discount=money(b.discount??b.discount_amount??0); const type=b.discount_type??'amount';
  if(tender===null||expected===null||discount===null||!['amount','percent'].includes(type)||(type==='percent'&&discount>10000))return json({error:'Invalid amount.'},400);
  if(discount>0&&!['admin','manager'].includes(s.role))return json({error:'Manager must approve a discount.'},403);
  const branch=Number(b.branch_id);
  if(!num(branch))return json({error:'Invalid branch.'},400);
  // FEFO allocation is server-owned. Ignore the browser's batch hint; combine duplicate medicine requests.
  const merged=new Map();
  for(const x of b.items){
    const mid=Number(x.medicine_id),q=Number(x.quantity);
    if(!num(mid)||!num(q)||q>10000)return json({error:'Choose a valid medicine and quantity.'},400);
    merged.set(mid,(merged.get(mid)||0)+q);
  }
  const items=Array.from(merged,([medicine_id,quantity])=>({medicine_id,quantity})).sort((a,b)=>a.medicine_id-b.medicine_id);
  if(items.some(x=>x.quantity>10000))return json({error:'Quantity too large.'},400);
  const fingerprint=await hmac(c.secret,'sale:'+c.id+':'+JSON.stringify({items,branch,tender,expected,discount,type}));
  const old=await row(c.db,'SELECT fingerprint,sale_id FROM pharmacy_cash_intents WHERE user_id=? AND request_id=?',[s.id,id]);
  if(old){
    if(old.fingerprint!==fingerprint)return json({error:'This reference belongs to a different cart. Check the previous receipt.'},409);
    const r=await receipt(c,s,id);return r?json(r):json({error:'Checkout is pending; verify the existing reference.'},409);
  }
  const retailTable=await row(c.db,"SELECT name FROM sqlite_schema WHERE type='table' AND name='pharmacy_retail_intents'");
  if(retailTable&&await row(c.db,`SELECT id FROM pharmacy_retail_intents WHERE installation_id=? AND user_id=? AND
      (status IN ('creating','pending','uncertain','paid_review') OR (status='completed' AND acknowledged_at IS NULL))`,[c.id,s.id]))
    return json({error:'Resolve the existing merchant checkout before collecting cash.'},409);
  const br=await row(c.db,'SELECT id FROM branches WHERE id=? AND is_active=1',[branch]);
  if(!br)return json({error:'Branch unavailable.'},409);
  const lines=[];let subtotal=0;
  for(const x of items){
    const m=await row(c.db,`SELECT brand_name,prescription_required,controlled_drug,vat_rate,is_active,default_selling_price
        FROM medicines WHERE id=?`,[x.medicine_id]);
    if(!m||m.is_active!==1||m.prescription_required||m.controlled_drug)return json({error:'This medicine is unavailable or requires the pharmacist-controlled workflow. No sale recorded.'},409);
    const batches=await rows(c.db,`SELECT id,quantity,selling_price FROM batches WHERE medicine_id=? AND branch_id=?
      AND status='active' AND quantity>0 AND expiry_date>=date('now') ORDER BY expiry_date,id LIMIT 50`,[x.medicine_id,branch]);
    let remaining=x.quantity;
    for(const b of batches){
      if(!remaining)break;
      const quantity=Math.min(remaining,b.quantity),price=money(b.selling_price>0?b.selling_price:m.default_selling_price);
      const vat=Math.round(Number(m.vat_rate)*100);
      if(!num(quantity)||!price||!Number.isSafeInteger(vat)||vat<0||vat>10000||!Number.isSafeInteger(price*quantity)||subtotal+price*quantity>MAX)return json({error:'Invalid stock pricing.'},409);
      const line=price*quantity;subtotal+=line;lines.push({medicine_id:x.medicine_id,batch_id:b.id,quantity,price,vat,line});remaining-=quantity;
    }
    if(remaining)return json({error:'Insufficient unexpired branch stock. No sale recorded.'},409);
  }
  if(lines.length>60)return json({error:'Too many stock batches in one sale.'},400);
  const discountMinor=type==='percent'?Math.round(subtotal*discount/10000):discount;
  if(discountMinor>subtotal)return json({error:'Discount exceeds subtotal.'},400);
  let allocated=0, tax=0, runningSubtotal=0;
  for(let i=0;i<lines.length;i++){
    const x=lines[i];runningSubtotal+=x.line;
    const cumulative=i===lines.length-1?discountMinor:Math.round(discountMinor*runningSubtotal/subtotal);
    x.discount=cumulative-allocated;allocated=cumulative;x.tax=Math.round((x.line-x.discount)*x.vat/10000);tax+=x.tax;
  }
  const total=subtotal-discountMinor+tax;
  if(total!==expected)return json({error:'The server total has changed. Refresh your cart before collecting cash.'},409);
  if(total<=0||total>MAX||tender<total)return json({error:'Cash tender is less than the verified total or amount is invalid.'},400);
  const stamp=new Date().toISOString();
  const invoice='HP-'+crypto.randomUUID();
  const xid=()=>'(SELECT sale_id FROM pharmacy_cash_intents WHERE user_id=? AND request_id=?)';
  const ops=[
    stmt(c.db,'INSERT INTO pharmacy_cash_intents(user_id,request_id,fingerprint,invoice,created_at) VALUES(?,?,?,?,?)',[s.id,id,fingerprint,invoice,Math.floor(Date.now()/1000)]),
    stmt(c.db,`INSERT INTO sales(customer_id,user_id,branch_id,prescription_id,subtotal,vat_amount,discount_amount,discount_type,total_amount,payment_method,amount_paid,change_amount,loyalty_points_earned,loyalty_points_redeemed,status,invoice_number,created_at)
      VALUES(NULL,?,?,NULL,?,?,?,?,?,'cash',?,?,0,0,'completed',?,?)`,[s.id,branch,subtotal/100,tax/100,discountMinor/100,type,total/100,tender/100,(tender-total)/100,invoice,stamp]),
    stmt(c.db,'UPDATE pharmacy_cash_intents SET sale_id=(SELECT id FROM sales WHERE invoice_number=?) WHERE user_id=? AND request_id=?',[invoice,s.id,id]),
  ];
  for(const l of lines){
    ops.push(
      stmt(c.db,'INSERT INTO pharmacy_cash_claims(invoice,batch_id,medicine_id,branch_id,quantity,unit_price_minor,vat_basis_points) VALUES(?,?,?,?,?,?,?)',[invoice,l.batch_id,l.medicine_id,branch,l.quantity,l.price,l.vat]),
      stmt(c.db,`INSERT INTO sale_items(sale_id,medicine_id,batch_id,quantity,unit_price,discount,vat_rate,vat_amount,subtotal) VALUES(${xid()},?,?,?,?,?,?,?,?)`,[s.id,id,l.medicine_id,l.batch_id,l.quantity,l.price/100,l.discount/100,l.vat/100,l.tax/100,l.line/100]),
      stmt(c.db,`INSERT INTO inventory_adjustments(medicine_id,batch_id,adjustment_type,quantity,reason,user_id,created_at) VALUES(?,?,'decrease',?,?,?,?)`,[l.medicine_id,l.batch_id,l.quantity,'Cash sale '+invoice,s.id,stamp])
    );
  }
  ops.push(stmt(c.db,`INSERT INTO payments(sale_id,amount,method,reference,status,created_at) VALUES(${xid()},?,'cash',?,'completed',?)`,[s.id,id,total/100,'CASH-'+invoice,stamp]),
    stmt(c.db,'INSERT INTO pharmacy_security_audit(user_id,event,occurred_at) VALUES(?,?,?)',[s.id,'cash_sale_committed',Math.floor(Date.now()/1000)]));
  try{await auditedBatch(c,'cash.sale','pos',id,ops);}catch{
    // Do not assume timeout/failure means no commit. Recover the exact idempotency key instead.
    const duplicate=await row(c.db,'SELECT fingerprint FROM pharmacy_cash_intents WHERE user_id=? AND request_id=?',[s.id,id]);
    if(duplicate?.fingerprint===fingerprint){const r=await receipt(c,s,id);if(r)return json(r);}
    return json({error:'Sale not confirmed. Check this reference before retrying; stock may have changed.'},409);
  }
  const committed=await receipt(c,s,id);
  return committed?json(committed,201):json({error:'Payment receipt not yet confirmed. Check this same reference.'},503);
}
