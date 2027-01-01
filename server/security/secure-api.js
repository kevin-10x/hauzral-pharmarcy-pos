import { json } from '../utils/d1.js';
import { config, ready, session, rawToken, authApi, VERIFIED_SESSION, rows, row } from './session.js';
import { cashSale, cashReceipt } from './cash-sale.js';
import { medicineRoutes } from '../routes/medicines.js';
import { inventoryRoutes } from '../routes/inventory.js';
import { posRoutes } from '../routes/pos.js';
import { customerRoutes } from '../routes/customers.js';
import { supplierRoutes } from '../routes/suppliers.js';
import { prescriptionRoutes } from '../routes/prescriptions.js';
import { reportRoutes } from '../routes/reports.js';
import { settingsRoutes } from '../routes/settings.js';

const readRoutes={medicines:medicineRoutes,inventory:inventoryRoutes,pos:posRoutes,customers:customerRoutes,suppliers:supplierRoutes,prescriptions:prescriptionRoutes,reports:reportRoutes,settings:settingsRoutes};
const deny=()=>json({error:'Your role is not permitted to access this feature.'},403);
const held=()=>json({error:'This workflow is held for transaction integrity and clinical review. No records were changed.'},503);
function allowedRead(role,key,path){
  if(['medicines','inventory'].includes(key))return true;
  if(key==='customers')return ['pharmacist','admin'].includes(role);
  if(key==='prescriptions')return role==='pharmacist';
  if(key==='suppliers')return ['admin','manager'].includes(role);
  if(key==='reports')return ['admin','manager'].includes(role)&&['/dashboard','/sales-report','/inventory-report','/profit-report','/purchase-recommendations','/cash-summary','/export'].includes(path);
  if(key==='pos'){
    if(path==='/shift/current')return true;
    // Global transaction history is restricted to finance/owner roles. Clinical identities are not released to cashiers.
    return ['admin','manager'].includes(role)&&['/sales','/profit','/today-summary','/till-reconciliation'].includes(path);
  }
  if(key==='settings')return role==='admin'&&['/branches','/insurance'].includes(path);
  return false;
}
const headers={
  'Cache-Control':'no-store','X-Content-Type-Options':'nosniff','X-Frame-Options':'DENY',
  'Referrer-Policy':'no-referrer','Permissions-Policy':'camera=(),microphone=(),geolocation=(),payment=()',
  'Content-Security-Policy':"default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; font-src 'self'; connect-src 'self'; object-src 'none'; frame-src 'none'; frame-ancestors 'none'; base-uri 'self'; form-action 'self'",
  'X-Robots-Tag':'noindex, nofollow','Strict-Transport-Security':'max-age=31536000; includeSubDomains'
};
export function secureResponse(r){
  const h=new Headers(r.headers);for(const [k,v] of Object.entries(headers))h.set(k,v);
  h.delete('Access-Control-Allow-Origin');h.delete('Access-Control-Allow-Credentials');
  return new Response(r.body,{status:r.status,headers:h});
}
export async function secureApi(request,env){
  try{
    const url=new URL(request.url);
    const origin=request.headers.get('origin');
    if(origin&&origin!==url.origin)return secureResponse(json({error:'Cross-origin request denied.'},403));
    if(request.method==='OPTIONS')return secureResponse(new Response(null,{status:204}));
    if(!['GET','POST','PUT','DELETE','HEAD'].includes(request.method))return secureResponse(json({error:'Method not allowed.'},405));
    if(request.method!=='GET'&&request.method!=='HEAD'){
      const n=Number(request.headers.get('content-length')||0);
      if(!Number.isFinite(n)||n>262144)return secureResponse(json({error:'Request too large.'},413));
      if(request.body){
        const reader=request.clone().body.getReader();let size=0;
        while(true){const next=await reader.read();if(next.done)break;size+=next.value.byteLength;if(size>262144){void reader.cancel();return secureResponse(json({error:'Request too large.'},413));}}
      }
      if(request.method!=='DELETE'&&!request.headers.get('content-type')?.toLowerCase().startsWith('application/json'))return secureResponse(json({error:'JSON required.'},415));
    }
    const parts=url.pathname.split('/').filter(Boolean);
    if(parts[0]!=='api')return secureResponse(json({error:'Not found.'},404));
    const key=parts[1],rest=parts.slice(2),path='/'+rest.join('/');
    const c=config(env);
    if(key==='health'&&parts.length===2&&request.method==='GET'){
      const available=await ready(c);return secureResponse(json({status:available?'ok':'locked',data_access:available?'configured':'locked',deployment_model:'single-pharmacy',live_payments:false,clinical_writes:false},available?200:503));
    }
    if(key==='auth'&&path==='/config'&&request.method==='GET')return secureResponse(json({demo_mode:false,google_client_id:null,needs_setup:false,medical_ai:false,retail_methods:['cash'],data_access:await ready(c)?'configured':'locked'}));
    const publicAuth=key==='auth'&&request.method==='POST'&&['/login','/forgot-password'].includes(path);
    // Reject anonymous requests before reading any operational table.
    if(!publicAuth&&!rawToken(request))return secureResponse(json({error:'Sign in required.'},401));
    if(!await ready(c))return secureResponse(json({error:'This pharmacy is locked until its administrator completes security setup.'},503));
    const s=await session(request,c);
    if(key==='auth')return secureResponse(await authApi(request,c,path,s));
    if(!s)return secureResponse(json({error:'Session expired or revoked.'},401));
    if(s.locked)return secureResponse(json({error:'Station locked.'},423));
    if(key==='employees'){
      if(s.role!=='admin')return secureResponse(deny());
      if(request.method==='GET'&&path==='/')return secureResponse(await authApi(request,c,'/users',s));
      if(request.method==='POST'&&path==='/')return secureResponse(await authApi(request,c,'/register',s));
      if(['PUT','DELETE'].includes(request.method)&&/^\/\d+$/.test(path))return secureResponse(await authApi(request,c,'/users'+path,s));
      return secureResponse(held());
    }
    if(key==='ai')return secureResponse(json({error:'Clinical AI is disabled until privacy and clinical validation are complete. Consult a qualified pharmacist.'},503));
    if(key==='pos'&&path==='/sale'&&request.method==='POST')return secureResponse(await cashSale(request,c,s));
    if(key==='pos'&&rest[0]==='receipt'&&rest.length===2&&request.method==='GET')return secureResponse(await cashReceipt(request,c,s,rest[1]));
    // Do not mount legacy mutation handlers in a real-data installation until transactional and role review is complete.
    if(!['GET','HEAD'].includes(request.method))return secureResponse(held());
    if(key==='notifications')return secureResponse(held());
    if(key==='settings'&&path==='/'){
      if(s.role!=='admin')return secureResponse(deny());
      const list=await rows(c.db,"SELECT key,value,category FROM settings WHERE key IN ('business_name','business_phone','business_address','currency','tax_pin','vat_rate','low_stock_threshold','expiry_alert_days','payment_methods')");
      const result=Object.fromEntries(list.map(x=>[x.key,{value:x.value,category:x.category}]));
      result.payment_methods={value:'cash',category:'financial'};
      return secureResponse(json(result));
    }
    if(!readRoutes[key]||!allowedRead(s.role,key,path))return secureResponse(deny());
    const scoped={...env,[VERIFIED_SESSION]:{id:s.id,username:s.username,role:s.role,full_name:s.full_name}};
    return secureResponse(await readRoutes[key](request,scoped,path,c.db));
  }catch{
    // Never reveal SQL, provider secrets, stack traces, account details or patient values.
    return secureResponse(json({error:'Unable to complete the request safely. Contact the pharmacy administrator.'},503));
  }
}
