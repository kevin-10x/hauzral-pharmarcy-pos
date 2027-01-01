import {hashPassword, verifyPassword} from './password.js';
import { json } from '../utils/d1.js';
import { auditedBatch,auditedWrite,auditSetActor } from './dha-audit.js';

import { VERIFIED_SESSION } from './identity.js';
export { VERIFIED_SESSION };
const ROLES = new Set(['admin','manager','pharmacist','cashier']);
const HEX64 = /^[a-f0-9]{64}$/;
const IDENT = /^[a-z0-9][a-z0-9-]{2,63}$/;
const now = () => Math.floor(Date.now()/1000);
const bytesHex = b => Array.from(new Uint8Array(b), a => a.toString(16).padStart(2,'0')).join('');
export const randomToken = () => bytesHex(crypto.getRandomValues(new Uint8Array(32)));
export function config(env){
  const id=env?.PHARMACY_INSTALLATION_ID;
  const secret=env?.PHARMACY_SECURITY_KEY;
  if(env?.PHARMACY_MODE!=='single-pharmacy-v1'||typeof id!=='string'||!IDENT.test(id)||typeof secret!=='string'||!HEX64.test(secret)||/^(.)(\1){63}$/.test(secret)||String(env?.DEMO_MODE).toLowerCase()==='true'||!env?.DB) return null;
  return {id,secret,db:env.DB};
}
export function stmt(db,sql,args=[]){return args.length?db.prepare(sql).bind(...args):db.prepare(sql);}
export async function row(db,sql,args=[]){return await stmt(db,sql,args).first();}
export async function rows(db,sql,args=[]){return (await stmt(db,sql,args).all()).results;}
export async function write(db,sql,args=[]){return await stmt(db,sql,args).run();}
export async function hmac(secret,s){
  const e=new TextEncoder();
  const key=await crypto.subtle.importKey('raw',e.encode(secret),{name:'HMAC',hash:'SHA-256'},false,['sign']);
  return bytesHex(await crypto.subtle.sign('HMAC',key,e.encode(s)));
}
export async function ready(c){
  if(!c)return false;
  try{
    const m=await row(c.db,'SELECT installation_id, schema_version, enabled FROM pharmacy_installation WHERE singleton=1');
    return m?.installation_id===c.id&&m?.schema_version===1&&m?.enabled===1;
  }catch{return false;}
}
export function rawToken(request){
  const v=request.headers.get('authorization')||'';
  return /^Bearer hp1\.[a-f0-9]{64}$/.test(v)?v.slice(7):null;
}
function safeUser(u){return {id:u.id,username:u.username,full_name:u.full_name,role:u.role,email:u.email??null,phone:u.phone??null,avatar:null,is_active:1,has_pin:false,two_factor_enabled:0,last_login:u.last_login??null,created_at:u.created_at??null};}
export async function session(request,c){
  const token=rawToken(request);
  if(!token)return null;
  const hash=await hmac(c.secret,'session:'+c.id+':'+token);
  const s=await row(c.db,`SELECT u.id,u.username,u.full_name,u.role,u.email,u.phone,u.last_login,u.created_at,s.locked,s.expires_at
    FROM pharmacy_sessions s JOIN pharmacy_staff_access a ON a.user_id=s.user_id AND a.installation_id=s.installation_id
    JOIN users u ON u.id=s.user_id
    WHERE s.token_hash=? AND s.installation_id=? AND s.expires_at>? AND a.enabled=1 AND u.is_active=1`,[hash,c.id,now()]);
  return s&&ROLES.has(s.role)?{...safeUser(s),locked:!!s.locked,hash,expires:s.expires_at}:null;
}
async function limit(c,request,identifier){
  const t=now(); const slot=Math.floor(t/900);
  // CF-Connecting-IP is overwritten by Cloudflare at the Worker edge. An absent header gets a shared bucket.
  const ip=(request.headers.get('cf-connecting-ip')||'local').slice(0,80);
  for(const [kind,value,max] of [['ip',ip,30],['account',identifier,8]]){
    const bucket=await hmac(c.secret,`limit:${c.id}:${kind}:${value}:${slot}`);
    const r=await stmt(c.db,`INSERT INTO pharmacy_auth_limits(bucket,hits,expires_at) VALUES(?,1,?)
      ON CONFLICT(bucket) DO UPDATE SET hits=hits+1 RETURNING hits`,[bucket,(slot+1)*900]).first();
    if(!r||r.hits>max)return false;
  }
  return true;
}
function passwordOk(p){return typeof p==='string'&&p.length>=12&&new TextEncoder().encode(p).length<=72;}
function cleanString(v,max=160){return typeof v==='string'?v.trim().slice(0,max):'';}
async function issue(c,u){
  const token='hp1.'+randomToken();
  const hash=await hmac(c.secret,'session:'+c.id+':'+token);
  const ts=now(), expiry=ts+8*3600;
  auditSetActor(c.audit,u);
  await auditedBatch(c,'account.login','auth',u.id,[
    stmt(c.db,'INSERT INTO pharmacy_sessions(token_hash,installation_id,user_id,expires_at) VALUES(?,?,?,?)',[hash,c.id,u.id,expiry]),
    stmt(c.db,'UPDATE users SET last_login=? WHERE id=?',[new Date().toISOString(),u.id]),
    stmt(c.db,'INSERT INTO pharmacy_security_audit(user_id,event,occurred_at) VALUES(?,?,?)',[u.id,'sign_in',ts]),
    stmt(c.db,'DELETE FROM pharmacy_sessions WHERE expires_at<=?',[ts]),
    stmt(c.db,'DELETE FROM pharmacy_auth_limits WHERE expires_at<=?',[ts])
  ]);
  return json({token,user:safeUser(u)});
}
const generic=()=>json({error:'Invalid username or password.'},401);
const denied=()=>json({error:'Insufficient permissions.'},403);
const unavailable=()=>json({error:'This sign-in method is unavailable. Contact the pharmacy administrator.'},503);
export async function authApi(request,c,path,s){
  const m=request.method; const p=path.split('/').filter(Boolean); const segment=p[0]||'';
  if(m==='GET'&&segment==='config'&&p.length===1)return json({demo_mode:false,google_client_id:null,needs_setup:false,medical_ai:false,retail_methods:['cash']});
  if(m==='POST'&&segment==='login'&&p.length===1){
    const body=await request.json().catch(()=>null); const username=cleanString(body?.username,80);
    if(!username||typeof body?.password!=='string'||new TextEncoder().encode(body.password).length>72)return generic();
    if(!await limit(c,request,username.toLowerCase()))return json({error:'Too many attempts. Try again in 15 minutes.'},429);
    const u=await row(c.db,`SELECT u.* FROM users u JOIN pharmacy_staff_access a ON a.user_id=u.id
      WHERE u.username=? AND a.installation_id=? AND a.enabled=1 AND u.is_active=1`,[username,c.id]);
    const valid=await verifyPassword(body.password,u&&ROLES.has(u.role)?u.password:null);
    if(!u||!ROLES.has(u.role)||!valid)return generic();
    return issue(c,u);
  }
  if(m==='POST'&&segment==='forgot-password')return json({success:true,message:'Contact your pharmacy administrator to arrange a verified password reset.'});
  if(['google','reset-password','set-pin'].includes(segment))return unavailable();
  if(!s)return json({error:'Sign in required.'},401);
  if(m==='POST'&&segment==='logout'){
    await auditedWrite(c,'account.logout','auth',s.id,stmt(c.db,'DELETE FROM pharmacy_sessions WHERE token_hash=?',[s.hash]));return json({success:true});
  }
  if(m==='POST'&&segment==='lock'){
    await auditedWrite(c,'account.lock','auth',s.id,stmt(c.db,'UPDATE pharmacy_sessions SET locked=1 WHERE token_hash=?',[s.hash]));return json({success:true});
  }
  if(m==='POST'&&segment==='unlock'){
    const b=await request.json().catch(()=>null);
    if(b?.user_id!==undefined&&Number(b.user_id)!==s.id)return denied();
    if(typeof b?.password!=='string'||new TextEncoder().encode(b.password).length>72)return generic();
    if(!await limit(c,request,s.username.toLowerCase()))return json({error:'Too many attempts.'},429);
    const u=await row(c.db,'SELECT * FROM users WHERE id=? AND is_active=1',[s.id]);
    if(!await verifyPassword(b.password,u?.password))return generic();
    await auditedWrite(c,'account.unlock','auth',s.id,stmt(c.db,'UPDATE pharmacy_sessions SET locked=0 WHERE token_hash=?',[s.hash]));
    return json({token:rawToken(request),user:safeUser(u),success:true});
  }
  if(s.locked)return json({error:'Station locked.'},423);
  if(m==='GET'&&segment==='me')return json(safeUser(s));
  // All staff lifecycle changes are admin-only. Existing legacy users are not automatically enrolled.
  if(segment==='users'&&m==='GET'&&p.length===1){
    if(s.role!=='admin')return denied();
    return json(await rows(c.db,`SELECT u.id,u.username,u.full_name,u.role,u.email,u.phone,u.is_active,u.created_at,u.last_login
      FROM users u JOIN pharmacy_staff_access a ON a.user_id=u.id WHERE a.installation_id=? AND a.enabled=1`,[c.id]));
  }
  if(segment==='register'&&m==='POST'){
    if(s.role!=='admin')return denied();
    const b=await request.json().catch(()=>null); const username=cleanString(b?.username,80),name=cleanString(b?.full_name),role=b?.role;
    if(!/^[a-zA-Z0-9_.-]{3,80}$/.test(username)||!name||!ROLES.has(role)||!passwordOk(b?.password))return json({error:'Provide a unique username, name, valid role and password of at least 12 characters (maximum 72 bytes).'},400);
    const password=await hashPassword(b.password),ts=now();
    try{await auditedBatch(c,'account.register','employees',null,[
      stmt(c.db,'INSERT INTO users(username,password,full_name,role,email,phone,is_active,created_at) VALUES(?,?,?,?,?,?,1,?)',[username,password,name,role,cleanString(b.email)||null,cleanString(b.phone,32)||null,new Date().toISOString()]),
      stmt(c.db,'INSERT INTO pharmacy_staff_access(user_id,installation_id,enabled,enrolled_at) SELECT id,?,1,? FROM users WHERE username=?',[c.id,ts,username]),
      stmt(c.db,'INSERT INTO pharmacy_security_audit(user_id,event,occurred_at) VALUES(?,?,?)',[s.id,'staff_created',ts])
    ]);}catch{return json({error:'Account could not be created. Check unique username and email.'},409);}
    const u=await row(c.db,'SELECT id,username,full_name,role,email,phone,created_at,last_login FROM users WHERE username=?',[username]);
    return json(safeUser(u),201);
  }
  if(segment==='users'&&p.length===2&&['PUT','DELETE'].includes(m)){
    if(s.role!=='admin')return denied();
    const id=Number(p[1]); if(!Number.isSafeInteger(id)||id<=0)return json({error:'Invalid user.'},400);
    const u=await row(c.db,'SELECT u.* FROM users u JOIN pharmacy_staff_access a ON a.user_id=u.id WHERE u.id=? AND a.installation_id=?',[id,c.id]);
    if(!u)return json({error:'Staff account not found.'},404);
    const b=m==='DELETE'?{is_active:false}:await request.json().catch(()=>null);
    if(!b||typeof b!=='object')return json({error:'Invalid update.'},400);
    if(b.role!==undefined&&!ROLES.has(b.role))return json({error:'Invalid role.'},400);
    if(b.is_active!==undefined&&typeof b.is_active!=='boolean'&&![0,1].includes(b.is_active))return json({error:'Invalid active state.'},400);
    if(id===s.id&&(b.is_active===false||b.is_active===0||b.role&&b.role!=='admin'))return denied();
    if(b.password!==undefined&&!passwordOk(b.password))return json({error:'Password must be at least 12 characters (maximum 72 bytes).'},400);
    const active=b.is_active===undefined?u.is_active:Number(!!b.is_active),role=b.role??u.role;
    const pwd=b.password?await hashPassword(b.password):u.password;
    try{await auditedBatch(c,'account.update','employees',id,[
      stmt(c.db,'UPDATE users SET full_name=?,role=?,is_active=?,email=?,phone=?,password=?,reset_token=NULL,reset_expires=NULL,pin=NULL,updated_at=? WHERE id=?',[cleanString(b.full_name)||u.full_name,role,active,b.email!==undefined?cleanString(b.email)||null:u.email,b.phone!==undefined?cleanString(b.phone,32)||null:u.phone,pwd,new Date().toISOString(),id]),
      stmt(c.db,'UPDATE pharmacy_staff_access SET enabled=? WHERE user_id=? AND installation_id=?',[active,id,c.id]),
      stmt(c.db,'DELETE FROM pharmacy_sessions WHERE user_id=?',[id]),
      stmt(c.db,'INSERT INTO pharmacy_security_audit(user_id,event,occurred_at) VALUES(?,?,?)',[s.id,'staff_updated',now()])
    ]);}catch{return json({error:'Staff update failed.'},409);}
    return json({success:true});
  }
  return json({error:'Not found.'},404);
}
