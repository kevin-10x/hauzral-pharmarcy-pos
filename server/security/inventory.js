import { json } from '../utils/d1.js';
import { auditedWrite } from './dha-audit.js';
import { hmac, row, rows, stmt } from './session.js';

const UUID=/^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/;
const staff=new Set(['admin','manager','pharmacist']);
const positive=(n,max=Number.MAX_SAFE_INTEGER)=>Number.isSafeInteger(n)&&n>0&&n<=max;
const text=(v,max,min=1)=>typeof v==='string'&&v.trim().length>=min&&v.trim().length<=max&&!/[\u0000-\u001f\u007f]/.test(v.trim())?v.trim():null;
const price=(v,min=0)=>typeof v==='number'&&Number.isFinite(v)&&v>=0&&v<=1000000&&Math.abs(v*100-Math.round(v*100))<1e-6&&Math.round(v*100)>=min?Math.round(v*100):null;
const today=()=>new Date().toISOString().slice(0,10);
const validDate=v=>typeof v==='string'&&/^\d{4}-\d{2}-\d{2}$/.test(v)&&!Number.isNaN(Date.parse(v))&&new Date(v).toISOString().slice(0,10)===v;
const invalid=error=>json({error},400);
const conflict=error=>json({error},409);
const denied=()=>json({error:'Only authorized stock staff can change inventory.'},403);
const safeReceipt=r=>({success:true,request_id:r.request_id,operation:r.operation,medicine_id:r.medicine_id,
  branch_id:r.branch_id,batch_number:r.batch_number,quantity:r.quantity,before_quantity:r.before_quantity,
  after_quantity:r.after_quantity,external_receipt:r.external_receipt,created_at:r.created_at,status:'recorded'});
const receipt=async(c,s,id)=>row(c.db,'SELECT * FROM pharmacy_inventory_operations WHERE user_id=? AND request_id=?',[s.id,id]);
function replay(r,fingerprint){return r.fingerprint===fingerprint?json(safeReceipt(r)):conflict('This reference belongs to a different operation. Check the previous receipt.');}

export async function secureInventory(request,c,s,path) {
  if(!staff.has(s.role))return denied();
  if(request.method==='GET'&&path==='/options'){
    const branches=await rows(c.db,'SELECT id,name FROM branches WHERE is_active=1 ORDER BY name,id');
    const suppliers=await rows(c.db,'SELECT id,name FROM suppliers WHERE is_active=1 ORDER BY name,id');
    // No contact details, purchase balances or personal records are returned.
    return json({branches,suppliers});
  }
  if(request.method==='GET'&&/^\/adjustable-batches\/\d+$/.test(path)){
    const mid=Number(path.split('/').at(-1));if(!positive(mid))return invalid('Invalid medicine.');
    return json(await rows(c.db,`SELECT b.id,b.medicine_id,b.batch_number,b.quantity,b.expiry_date,b.status,b.branch_id,br.name AS branch_name
      FROM batches b JOIN branches br ON br.id=b.branch_id AND br.is_active=1
      JOIN medicines m ON m.id=b.medicine_id AND m.is_active=1 AND m.controlled_drug=0
      WHERE b.medicine_id=? ORDER BY b.expiry_date,b.id`,[mid]));
  }
  // Explicit safe cancellation of an unrecorded reference. It permanently prevents a delayed request from applying it.
  if(request.method==='POST'&&/^\/receipt\/[a-f0-9-]+\/abandon$/.test(path)){
    const id=path.split('/')[2];const b=await request.json().catch(()=>null);
    if(!UUID.test(id)||b?.confirm_abandon!==true)return invalid('Confirm cancellation of an unrecorded operation reference.');
    const prior=await receipt(c,s,id);
    if(prior)return json(safeReceipt(prior));
    try{await auditedWrite(c,'inventory.abandon','inventory',id,stmt(c.db,'INSERT INTO pharmacy_inventory_abandoned(request_id,user_id) VALUES(?,?)',[id,s.id]));}
    catch{
      const r=await receipt(c,s,id);
      if(r)return json(safeReceipt(r));
      const tomb=await row(c.db,'SELECT request_id FROM pharmacy_inventory_abandoned WHERE user_id=? AND request_id=?',[s.id,id]);
      if(!tomb)return conflict('This reference cannot be cancelled. Check existing records.');
    }
    return json({success:true,status:'abandoned',request_id:id});
  }
  if(request.method==='GET'&&path.startsWith('/receipt/')){
    const id=path.slice('/receipt/'.length);if(!UUID.test(id))return invalid('Invalid operation reference.');
    const r=await receipt(c,s,id);if(r)return json(safeReceipt(r));
    if(await row(c.db,'SELECT request_id FROM pharmacy_inventory_abandoned WHERE user_id=? AND request_id=?',[s.id,id]))return json({success:true,status:'abandoned',request_id:id});
    return json({error:'No recorded operation found. Retry the same reference or explicitly abandon it before starting another operation.'},404);
  }
  if(request.method!=='POST'||!['/stock-in','/adjust'].includes(path))return json({error:'This inventory workflow is not enabled. Record only physical deliveries or audited count corrections.'},503);
  const b=await request.json().catch(()=>null);
  if(!b||typeof b!=='object'||!UUID.test(b.client_request_id||'')||!positive(b.medicine_id)||!positive(b.branch_id)||!positive(b.quantity,100000))return invalid('A valid operation reference, medicine, branch and integer quantity are required.');
  const id=b.client_request_id;
  let operation,lot,reason,external=null,expiry,supplier,purchase,selling,existing=null,before;
  if(path==='/stock-in'){
    operation='stock_in';lot=text(b.batch_number,80);external=text(b.external_receipt,120);
    expiry=b.expiry_date;supplier=b.supplier_id;purchase=price(b.purchase_price);selling=price(b.selling_price,1);
    if(!lot||!external||!positive(supplier)||purchase===null||selling===null||!validDate(expiry)||b.physical_stock_received!==true)
      return invalid('Confirm actual delivery and enter batch, supplier, delivery document, expiry date and actual prices.');
    external=external.toUpperCase();reason='Physical stock receipt';
  }else{
    operation={add:'increase',remove:'decrease',increase:'increase',decrease:'decrease'}[b.adjustment_type];
    reason=text(b.reason,240,3);
    if(!operation||!reason||!positive(b.batch_id)||!Number.isSafeInteger(b.expected_quantity)||b.expected_quantity<0||b.count_confirmed!==true)
      return invalid('Select an exact batch, review its current quantity and confirm a counted stock correction with a reason.');
  }
  const fingerprint=await hmac(c.secret,'inventory:'+c.id+':'+JSON.stringify(
    operation==='stock_in'?{operation,m:b.medicine_id,branch:b.branch_id,q:b.quantity,lot,external,expiry,supplier,purchase,selling}:
      {operation,m:b.medicine_id,branch:b.branch_id,q:b.quantity,batch:b.batch_id,expected:b.expected_quantity,reason}
  ));
  const prior=await receipt(c,s,id);if(prior)return replay(prior,fingerprint);
  if(await row(c.db,'SELECT request_id FROM pharmacy_inventory_abandoned WHERE request_id=?',[id]))return conflict('This operation reference was cancelled. Check its previous status.');
  const med=await row(c.db,'SELECT id,controlled_drug,is_active FROM medicines WHERE id=?',[b.medicine_id]);
  if(!med||med.is_active!==1||med.controlled_drug!==0)return conflict('The medicine is inactive, unclassified or requires a separate controlled-stock workflow.');
  if(!await row(c.db,'SELECT id FROM branches WHERE id=? AND is_active=1',[b.branch_id]))return conflict('The branch is not active.');
  if(operation==='stock_in'){
    if(expiry<today())return invalid('Expired stock cannot be received into saleable inventory.');
    if(!await row(c.db,'SELECT id FROM suppliers WHERE id=? AND is_active=1',[supplier]))return conflict('Choose an active supplier.');
    const matches=await rows(c.db,'SELECT * FROM batches WHERE medicine_id=? AND upper(trim(batch_number))=upper(trim(?)) AND (branch_id=? OR branch_id IS NULL) LIMIT 2',[b.medicine_id,lot,b.branch_id]);
    if(matches.length>1||matches.some(x=>x.branch_id!==b.branch_id))return conflict('This lot has ambiguous or unassigned legacy stock. Ask the owner to reconcile it before receiving more.');
    if(matches.length){
      const batch=matches[0];existing=batch.id;before=batch.quantity;
      if(batch.status!=='active'||batch.expiry_date!==expiry||batch.supplier_id!==supplier||price(batch.purchase_price)!==purchase||price(batch.selling_price,1)!==selling)
        return conflict('Existing lot metadata differs. No existing price, supplier or expiry was changed. Request a reviewed separate-lot reconciliation.');
    }else before=0;
  }else{
    const batch=await row(c.db,'SELECT * FROM batches WHERE id=? AND medicine_id=? AND branch_id=?',[b.batch_id,b.medicine_id,b.branch_id]);
    if(!batch)return conflict('Batch does not belong to that medicine and branch.');
    if(batch.quantity!==b.expected_quantity)return conflict('Stock changed after your count screen loaded. Refresh and physically recount before retrying.');
    existing=batch.id;before=batch.quantity;lot=batch.batch_number;expiry=batch.expiry_date;supplier=batch.supplier_id??null;
    purchase=price(batch.purchase_price);selling=price(batch.selling_price,1);
    if(purchase===null||selling===null||!validDate(expiry))return conflict('Legacy batch pricing or expiry needs review.');
    if(operation==='increase'&&(batch.status!=='active'||expiry<today()))return conflict('Expired or inactive stock cannot be increased into saleable inventory.');
  }
  const after=before+(operation==='decrease'?-b.quantity:b.quantity);
  if(!Number.isSafeInteger(before)||before<0||before>100000000||after<0||after>100000000)return invalid('This adjustment would produce invalid or negative stock.');
  try{
    await auditedWrite(c,operation==='stock_in'?'inventory.receive':'inventory.adjust','inventory',id,stmt(c.db,`INSERT INTO pharmacy_inventory_operations
      (request_id,user_id,fingerprint,operation,medicine_id,existing_batch_id,branch_id,batch_number,supplier_id,
      external_receipt,expiry_date,purchase_price_minor,selling_price_minor,quantity,before_quantity,after_quantity,reason)
      VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
      [id,s.id,fingerprint,operation,b.medicine_id,existing,b.branch_id,lot,supplier,external,expiry,purchase,selling,b.quantity,before,after,reason]));
  }catch{
    const r=await receipt(c,s,id);
    if(r)return replay(r,fingerprint);
    // An identical source delivery line cannot be added using a new reference.
    if(operation==='stock_in'&&await row(c.db,'SELECT request_id FROM pharmacy_inventory_operations WHERE operation=? AND supplier_id=? AND branch_id=? AND medicine_id=? AND upper(trim(batch_number))=upper(trim(?)) AND external_receipt=?',[operation,supplier,b.branch_id,b.medicine_id,lot,external]))
      return conflict('This supplier delivery line is already recorded. Check the original stock receipt with authorized staff.');
    return conflict('Stock or authorisation changed, or the journal is unavailable. No successful receipt was returned; check the operation reference before retrying.');
  }
  const recorded=await receipt(c,s,id);
  return recorded?json(safeReceipt(recorded),201):json({error:'Receipt could not be verified. Keep this reference and check again.'},503);
}
