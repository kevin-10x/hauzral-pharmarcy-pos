import {json} from '../utils/d1.js';
import {auditedBatch} from './dha-audit.js';
import {hmac,row,rows,stmt} from './session.js';
const UUID=/^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/;
const integer=(n,max=Number.MAX_SAFE_INTEGER)=>Number.isSafeInteger(n)&&n>0&&n<=max;
const MAX=100000000;
const money=n=>typeof n==='number'&&Number.isFinite(n)&&n>=0&&n<=MAX/100?Math.round(n*100):null;
const fail=(message,status=400)=>json({error:message},status);
const clean=(v,max=160)=>typeof v==='string'&&v.trim().length<=max?v.trim():null;
const isoDate=v=>typeof v==='string'&&/^\d{4}-\d\d-\d\d$/.test(v)&&Number.isFinite(Date.parse(v+'T00:00:00Z'))&&new Date(v+'T00:00:00Z').toISOString().slice(0,10)===v;
const day=()=>new Date(Date.now()+10800000).toISOString().slice(0,10);
const ts=()=>Math.floor(Date.now()/1000);
async function licensed(c,s){
  return !!await row(c.db,`SELECT cs.user_id FROM pharmacy_clinical_staff cs JOIN pharmacy_staff_access a ON a.user_id=cs.user_id
    JOIN users u ON u.id=cs.user_id WHERE cs.user_id=? AND a.installation_id=? AND a.enabled=1 AND u.role='pharmacist'
    AND u.is_active=1 AND cs.enabled=1 AND cs.verified_until>=date('now','+3 hours')`,[s.id,c.id]);
}
export async function clinicalEnabled(c,s,env){
  if(env.PHARMACY_CLINICAL_MODE!=='pharmacist-verified-v1'||s.role!=='pharmacist')return false;
  try{return await licensed(c,s)}catch{return false;}
}
async function clinicalRx(c,id){
  const rx=await row(c.db,`SELECT p.id,p.customer_id,p.doctor_name,p.doctor_license,p.hospital,p.prescription_date,p.notes,p.status,p.created_at,
    r.valid_until,c.name customer_name,c.allergies customer_allergies,
    (SELECT COUNT(*) FROM pharmacy_rx_dispenses d WHERE d.prescription_id=p.id AND d.sale_id IS NOT NULL) linked_sales_count
    FROM prescriptions p JOIN pharmacy_rx_registry r ON r.prescription_id=p.id JOIN customers c ON c.id=p.customer_id WHERE p.id=?`,[id]);
  if(!rx)return null;
  const items=await rows(c.db,`SELECT i.id,i.prescription_id,i.medicine_id,i.dosage,i.frequency,i.duration,i.quantity_prescribed,i.quantity_dispensed,i.notes,
    m.brand_name,m.generic_name,m.strength,m.dosage_form,m.default_selling_price unit_price,m.vat_rate,m.unit,
    COALESCE((SELECT SUM(b.quantity) FROM batches b WHERE b.medicine_id=m.id AND b.quantity>0 AND b.status='active' AND b.expiry_date>date('now','+3 hours')),0) total_stock
    FROM prescription_items i JOIN medicines m ON m.id=i.medicine_id WHERE i.prescription_id=? ORDER BY i.id`,[id]);
  return {...rx,clinical_verified:true,items};
}
async function register(request,c,s){
  const b=await request.json().catch(()=>null);
  if(!b||!UUID.test(b.client_request_id||'')||b.original_verified!==true||!integer(b.customer_id)||b.status!=='active'||b.image!=null||
    !isoDate(b.prescription_date)||!isoDate(b.valid_until)||b.prescription_date>day()||b.valid_until<day()||b.valid_until<b.prescription_date)
    return fail('Choose an existing patient, verify the signed original and enter accurate prescription and validity dates.');
  const doctor=clean(b.doctor_name),license=clean(b.doctor_license,100),external=clean(b.source_reference,100);
  const hospital=clean(b.hospital??'',160),notes=clean(b.notes??'',800);
  if(!doctor||!license||!external||hospital===null||notes===null||!Array.isArray(b.items)||!b.items.length||b.items.length>20)return fail('Prescriber, license, original reference and 1–20 medicine items are required.');
  if(b.diagnosis||b.patient_name||b.patient_phone)return fail('Do not add unnecessary patient identifiers or diagnosis in the prescription registry.');
  const items=[],seen=new Set();
  for(const i of b.items){
    const mid=i.medicine_id,q=i.quantity_prescribed,dose=clean(i.dosage,200),freq=clean(i.frequency,150),duration=clean(i.duration,150),note=clean(i.notes??'',500);
    if(!integer(mid)||!integer(q,10000)||seen.has(mid)||!dose||!freq||!duration||note===null||Number(i.quantity_dispensed??0)!==0||i.id!=null)
      return fail('Enter exact directions, whole prescribed quantities and distinct medicines; previously dispensed amounts cannot be registered as new.');
    seen.add(mid);items.push({mid,q,dose,freq,duration,note});
  }
  items.sort((a,z)=>a.mid-z.mid);
  const referenceHash=await hmac(c.secret,'rx-source:'+c.id+':'+license.toLowerCase()+':'+external.toLowerCase());
  const fingerprint=await hmac(c.secret,'rx-create:'+c.id+':'+JSON.stringify({patient:b.customer_id,doctor,license,external,hospital,notes,dates:[b.prescription_date,b.valid_until],items}));
  const previous=await row(c.db,'SELECT prescription_id,fingerprint FROM pharmacy_rx_create_intents WHERE user_id=? AND request_id=?',[s.id,b.client_request_id]);
  if(previous)return previous.fingerprint===fingerprint&&previous.prescription_id?json(await clinicalRx(c,previous.prescription_id)):fail('Reference already used for another prescription.',409);
  const patient=await row(c.db,'SELECT id FROM customers WHERE id=? AND is_active=1',[b.customer_id]);
  if(!patient)return fail('Selected patient is unavailable.',409);
  const meds=await rows(c.db,'SELECT id FROM medicines WHERE id IN ('+items.map(()=>'?').join(',')+') AND is_active=1 AND controlled_drug=0',items.map(v=>v.mid));
  if(meds.length!==items.length)return fail('One or more medicines are inactive or require the separate controlled-drug workflow.',409);
  const id=b.client_request_id, stamp=new Date().toISOString();
  const rxid='(SELECT prescription_id FROM pharmacy_rx_create_intents WHERE user_id=? AND request_id=?)';
  const ops=[
    stmt(c.db,'INSERT INTO pharmacy_rx_create_intents(user_id,request_id,fingerprint,source_reference_hash,created_at) VALUES(?,?,?,?,?)',[s.id,id,fingerprint,referenceHash,ts()]),
    stmt(c.db,`INSERT INTO prescriptions(customer_id,doctor_name,doctor_license,hospital,prescription_date,notes,status,created_at) VALUES(?,?,?,?,?,?,'active',?)`,
      [b.customer_id,doctor,license,hospital||null,b.prescription_date,notes||null,stamp]),
    stmt(c.db,'UPDATE pharmacy_rx_create_intents SET prescription_id=last_insert_rowid() WHERE user_id=? AND request_id=?',[s.id,id]),
    stmt(c.db,`INSERT INTO pharmacy_rx_registry(prescription_id,user_id,valid_until,created_at) VALUES(${rxid},?,?,?)`,[s.id,id,s.id,b.valid_until,ts()]),
    ...items.map(i=>stmt(c.db,`INSERT INTO prescription_items(prescription_id,medicine_id,dosage,frequency,duration,quantity_prescribed,quantity_dispensed,notes) VALUES(${rxid},?,?,?,?,?,0,?)`,[s.id,id,i.mid,i.dose,i.freq,i.duration,i.q,i.note||null])),
    stmt(c.db,'INSERT INTO pharmacy_security_audit(user_id,event,occurred_at) VALUES(?,?,?)',[s.id,'verified_prescription_registered',ts()])
  ];
  try{await auditedBatch(c,'rx.register','prescriptions',id,ops);}catch{
    const found=await row(c.db,'SELECT prescription_id,fingerprint FROM pharmacy_rx_create_intents WHERE user_id=? AND request_id=?',[s.id,id]);
    return found?.fingerprint===fingerprint&&found.prescription_id?json(await clinicalRx(c,found.prescription_id)):fail('Prescription not confirmed. Check the original reference before retrying; the reference may already exist.',409);
  }
  const result=await row(c.db,'SELECT prescription_id FROM pharmacy_rx_create_intents WHERE user_id=? AND request_id=?',[s.id,id]);
  return result?.prescription_id?json(await clinicalRx(c,result.prescription_id),201):fail('Prescription not confirmed; reuse the same request reference.',503);
}
async function plan(c,s,id,b){
  if(!integer(b.branch_id)||!Array.isArray(b.items)||b.items.length<1||b.items.length>20)return {error:'Select branch and 1–20 exact item quantities.'};
  const br=await row(c.db,'SELECT id,name FROM branches WHERE id=? AND is_active=1',[b.branch_id]);
  const rx=await row(c.db,`SELECT p.id,p.customer_id,p.status,p.prescription_date,r.valid_until FROM prescriptions p
    JOIN pharmacy_rx_registry r ON r.prescription_id=p.id JOIN customers c ON c.id=p.customer_id
    WHERE p.id=? AND c.is_active=1`,[id]);
  if(!br||!rx||!['active','partial'].includes(rx.status)||rx.prescription_date>day()||rx.valid_until<day())return {error:'Prescription, patient or branch unavailable; original must be registered and still valid.'};
  const seen=new Set(),lines=[];let subtotal=0,tax=0;
  for(const x of [...b.items].sort((a,z)=>a.id-z.id)){
    if(!integer(x.id)||!integer(x.quantity,10000)||!Number.isSafeInteger(x.expected_dispensed)||x.expected_dispensed<0||seen.has(x.id))return {error:'Invalid prescription item or quantity.'};
    seen.add(x.id);
    const m=await row(c.db,`SELECT i.id,i.medicine_id,i.quantity_prescribed,i.quantity_dispensed,m.brand_name,m.strength,m.vat_rate,m.default_selling_price FROM prescription_items i
      JOIN medicines m ON m.id=i.medicine_id WHERE i.id=? AND i.prescription_id=? AND m.is_active=1 AND m.controlled_drug=0`,[x.id,id]);
    if(!m||m.quantity_dispensed!==x.expected_dispensed||m.quantity_prescribed-m.quantity_dispensed<x.quantity)return {error:'Prescribed quantity changed or requested quantity exceeds the remaining amount.'};
    const batches=await rows(c.db,`SELECT id,quantity,batch_number,expiry_date,selling_price FROM batches WHERE medicine_id=? AND branch_id=? AND status='active'
      AND quantity>0 AND expiry_date>date('now','+3 hours') ORDER BY expiry_date,id LIMIT 50`,[m.medicine_id,b.branch_id]);
    let remain=x.quantity,current=m.quantity_dispensed;
    for(const batch of batches){
      if(!remain)break;
      const q=Math.min(remain,batch.quantity),price=money(batch.selling_price>0?batch.selling_price:m.default_selling_price),vat=Math.round(Number(m.vat_rate)*100);
      if(!integer(q)||!price||!Number.isSafeInteger(vat)||vat<0||vat>10000||subtotal+q*price>MAX)return {error:'Invalid batch pricing.'};
      const line=q*price,vatMinor=Math.round(line*vat/10000);
      subtotal+=line;tax+=vatMinor;
      lines.push({item_id:m.id,medicine_id:m.medicine_id,brand_name:m.brand_name,strength:m.strength,batch_id:batch.id,batch_number:batch.batch_number,expiry_date:batch.expiry_date,q,price,vat,line,vatMinor,current});
      remain-=q;current+=q;
    }
    if(remain)return {error:'Insufficient unexpired stock at this branch.'};
  }
  if(lines.length>60||subtotal+tax>MAX)return {error:'Transaction exceeds supported limits; review with the pharmacist.'};
  const total=subtotal+tax;
  const seal=await hmac(c.secret,'rx-quote:'+c.id+':'+s.id+':'+JSON.stringify({id,branch:b.branch_id,lines,total}));
  return {rx,branch:br,lines,subtotal,tax,total,seal};
}
async function committed(c,s,id,requestId){
  const x=await row(c.db,`SELECT d.sale_id,d.invoice,s.total_amount,s.amount_paid,s.change_amount,s.created_at FROM pharmacy_rx_dispenses d
    JOIN sales s ON s.id=d.sale_id WHERE d.user_id=? AND d.prescription_id=? AND d.request_id=? AND s.status='completed' AND s.payment_method='cash'`,[s.id,id,requestId]);
  if(!x)return null;
  const prescription=await clinicalRx(c,id);
  return {prescription,receipt:{invoice_number:x.invoice,sale_id:x.sale_id,total_amount:x.total_amount,amount_paid:x.amount_paid,change_amount:x.change_amount,payment_method:'cash',created_at:x.created_at}};
}
async function dispense(request,c,s,id){
  const b=await request.json().catch(()=>null);
  if(!b||!UUID.test(b.client_request_id||'')||b.payment_method!=='cash'||b.cash_received!==true||
      b.clinically_reviewed!==true||b.batch_verified!==true||typeof b.quote_token!=='string'||!Array.isArray(b.items))return fail('Confirm physical cash, actual selected batches, and completed pharmacist check. No provider payment is simulated.');
  const tender=money(b.amount_paid),expected=money(b.expected_total);
  if(tender===null||expected===null)return fail('Invalid cash tender.');
  const requestId=b.client_request_id;
  const fingerprint=await hmac(c.secret,'rx-dispense:'+c.id+':'+JSON.stringify({id,branch:b.branch_id,quote:b.quote_token,items:b.items,tender,expected}));
  const prior=await row(c.db,'SELECT fingerprint FROM pharmacy_rx_dispenses WHERE user_id=? AND request_id=?',[s.id,requestId]);
  if(prior){
    if(prior.fingerprint!==fingerprint)return fail('Reference belongs to a different dispense request.',409);
    const result=await committed(c,s,id,requestId);return result?json(result):fail('Not confirmed; recover the same request reference.',409);
  }
  const p=await plan(c,s,id,b);
  if(p.error)return fail(p.error,409);
  if(p.seal!==b.quote_token||p.total!==expected||tender<p.total)return fail('Stock, quantity or price changed. Do not collect or release medicines; obtain a new quote.',409);
  const inv='RX-'+crypto.randomUUID(),stamp=new Date().toISOString();
  const saleId='(SELECT sale_id FROM pharmacy_rx_dispenses WHERE invoice=?)';
  const ops=[
    stmt(c.db,'INSERT INTO pharmacy_cash_intents(user_id,request_id,fingerprint,invoice,created_at) VALUES(?,?,?,?,?)',[s.id,requestId,fingerprint,inv,ts()]),
    stmt(c.db,'INSERT INTO pharmacy_rx_dispenses(user_id,request_id,prescription_id,branch_id,fingerprint,invoice,created_at) VALUES(?,?,?,?,?,?,?)',[s.id,requestId,id,b.branch_id,fingerprint,inv,ts()]),
    stmt(c.db,`INSERT INTO sales(customer_id,user_id,branch_id,prescription_id,subtotal,vat_amount,discount_amount,discount_type,total_amount,payment_method,amount_paid,change_amount,status,invoice_number,created_at)
       VALUES(?,?,?,?,?,?,0,'amount',?,'cash',?,?,'completed',?,?)`,[null,s.id,b.branch_id,null,p.subtotal/100,p.tax/100,p.total/100,tender/100,(tender-p.total)/100,inv,stamp]),
    stmt(c.db,'UPDATE pharmacy_cash_intents SET sale_id=(SELECT id FROM sales WHERE invoice_number=?) WHERE invoice=?',[inv,inv]),
    stmt(c.db,'UPDATE pharmacy_rx_dispenses SET sale_id=(SELECT id FROM sales WHERE invoice_number=?) WHERE invoice=?',[inv,inv])
  ];
  for(const l of p.lines)ops.push(
    stmt(c.db,'INSERT INTO pharmacy_rx_claims(invoice,item_id,medicine_id,batch_id,expected_dispensed,quantity,unit_price_minor,vat_basis_points) VALUES(?,?,?,?,?,?,?,?)',[inv,l.item_id,l.medicine_id,l.batch_id,l.current,l.q,l.price,l.vat]),
    stmt(c.db,`INSERT INTO sale_items(sale_id,medicine_id,batch_id,quantity,unit_price,discount,vat_rate,vat_amount,subtotal) VALUES(${saleId},?,?,?,?,0,?,?,?)`,[inv,l.medicine_id,l.batch_id,l.q,l.price/100,l.vat/100,l.vatMinor/100,l.line/100]),
    stmt(c.db,`INSERT INTO inventory_adjustments(medicine_id,batch_id,adjustment_type,quantity,reason,user_id,created_at) VALUES(?,?,'decrease',?,?,?,?)`,[l.medicine_id,l.batch_id,l.q,'Clinical dispense '+inv,s.id,stamp])
  );
  ops.push(stmt(c.db,`INSERT INTO payments(sale_id,amount,method,reference,status,created_at) VALUES(${saleId},?,'cash',?,'completed',?)`,[inv,p.total/100,'CASH-'+inv,stamp]),
    stmt(c.db,'INSERT INTO pharmacy_security_audit(user_id,event,occurred_at) VALUES(?,?,?)',[s.id,'prescription_dispense_committed',ts()]));
  try{await auditedBatch(c,'rx.dispense','prescriptions',id,ops)}catch{
    const duplicate=await row(c.db,'SELECT fingerprint FROM pharmacy_rx_dispenses WHERE user_id=? AND request_id=?',[s.id,requestId]);
    if(duplicate?.fingerprint===fingerprint){const r=await committed(c,s,id,requestId);if(r)return json(r);}
    return fail('Dispense not confirmed. Check this exact receipt reference before retrying. Never release stock twice.',409);
  }
  const result=await committed(c,s,id,requestId);return result?json(result,201):fail('Receipt not confirmed; check this exact reference.',503);
}
export async function clinicalApi(request,c,s,path,env){
  if(s.role!=='pharmacist')return fail('Only a licensed pharmacist may register or dispense prescriptions.',403);
  if(!await clinicalEnabled(c,s,env))return fail('Clinical workflows require independently verified pharmacist enrollment and reviewed configuration.',503);
  if(request.method==='GET'&&path==='/capability'){
    return json({enabled:true,branches:await rows(c.db,'SELECT id,name FROM branches WHERE is_active=1 ORDER BY name')});
  }
  if(request.method==='POST'&&path==='/')return register(request,c,s);
  const m=/^\/(\d+)\/(quote|dispense|close|receipt)(?:\/([a-f0-9-]+))?$/.exec(path);
  if(!m||!integer(Number(m[1])))return fail('Clinical records cannot be deleted or directly edited; use the reviewed registration, dispensing or cancellation workflow.',405);
  const id=Number(m[1]);
  if(request.method==='GET'&&m[2]==='receipt'&&UUID.test(m[3]||'')){
    const result=await committed(c,s,id,m[3]);return result?json(result):fail('No verified receipt for exactly this reference.',404);
  }
  if(request.method!=='POST'||m[3])return fail('Method not available.',405);
  if(m[2]==='quote'){
    const b=await request.json().catch(()=>null);if(!b)return fail('Invalid quote request.');
    const p=await plan(c,s,id,b);
    return p.error?fail(p.error,409):json({quote_token:p.seal,branch:p.branch,lines:p.lines.map(l=>({item_id:l.item_id,medicine_id:l.medicine_id,brand_name:l.brand_name,strength:l.strength,batch_id:l.batch_id,batch_number:l.batch_number,expiry_date:l.expiry_date,quantity:l.q,unit_price:l.price/100,vat_amount:l.vatMinor/100})),subtotal:p.subtotal/100,vat_amount:p.tax/100,total_amount:p.total/100});
  }
  if(m[2]==='dispense')return dispense(request,c,s,id);
  if(m[2]==='close'){
    const b=await request.json().catch(()=>null),reason=clean(b?.reason,500);
    if(!reason)return fail('A cancellation reason is required.');
    try{await auditedBatch(c,'rx.cancel','prescriptions',id,[stmt(c.db,'INSERT INTO pharmacy_rx_closures(prescription_id,user_id,reason,closed_at) VALUES(?,?,?,?)',[id,s.id,reason,ts()]),stmt(c.db,'INSERT INTO pharmacy_security_audit(user_id,event,occurred_at) VALUES(?,?,?)',[s.id,'prescription_cancelled',ts()])]);}
    catch{return fail('Cancellation not confirmed or prescription not eligible.',409);}
    return json(await clinicalRx(c,id));
  }
  return fail('Workflow held.',405);
}
