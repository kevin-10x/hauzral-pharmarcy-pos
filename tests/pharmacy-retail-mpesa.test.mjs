import test from "node:test";
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { randomBytes } from "node:crypto";
import { posRoutes } from "../server/routes/pos.js";
import { signJwt } from "../server/utils/d1.js";

async function fixture(){
 const env={JWT_SECRET:"synthetic-"+randomBytes(24).toString("hex"),DEMO_MODE:"true",MPESA_LIVE_MODE:"true"};
 const token=await signJwt({id:1,username:"fixture-staff",role:"cashier",full_name:"Synthetic Staff"},env.JWT_SECRET,60);
 const request=(payload,authenticated=true)=>new Request("https://example.test/api/pos/sale",{method:"POST",headers:{"Content-Type":"application/json",...(authenticated?{Authorization:"Bearer "+token}:{})},body:JSON.stringify(payload)});
 return {env,request};
}

test("unverified M-Pesa retail requests fail closed before any database access, irrespective of demo/live flags or forged paid metadata",async()=>{
 const {env,request}=await fixture();let accesses=0;
 const db={prepare(){accesses++;throw Error("M-Pesa must never reach the database");}};
 for(const payment_method of ["mpesa","M-Pesa","MPESA"," m_pesa ","m pesa"]){
  for(const flags of [env,{...env,DEMO_MODE:"false",MPESA_LIVE_MODE:"false"}]){
   const result=await posRoutes(request({items:[{medicine_id:999,quantity:1}],payment_method,amount_paid:70,payment_reference:"fictional-reference",payment_confirmed:true,status:"completed"}),flags,"/sale",db);
   assert.equal(result.status,503);
   const body=await result.json();
   assert.equal(body.payment_status,"unavailable");assert.equal(body.provider_prompt_sent,false);assert.equal(body.payment_confirmed,false);assert.equal(body.sale_recorded,false);
   assert.equal(body.payment_reference,undefined);assert.equal(body.id,undefined);
   assert.match(body.error,/No payment prompt was sent/);
  }
 }
 assert.equal(accesses,0);
 const anonymous=await posRoutes(request({payment_method:"mpesa"},false),env,"/sale",db);
 assert.equal(anonymous.status,401);assert.equal(accesses,0);
 // Unrelated payment methods retain their existing validation behavior.
 for(const payment_method of ["cash","card","insurance","credit"]){
  const result=await posRoutes(request({items:[],payment_method}),env,"/sale",db);
  assert.equal(result.status,400);
  assert.match((await result.json()).error,/Items array/);
 }
 assert.equal(accesses,0);
});

test("the existing manual cash checkout path still records only its internal cash receipt in a synthetic in-memory DB",async()=>{
 const {env,request}=await fixture(),sqlite=new DatabaseSync(":memory:");
 try{
  sqlite.exec(`
   CREATE TABLE medicines(id INTEGER PRIMARY KEY,brand_name TEXT,generic_name TEXT,strength TEXT,default_selling_price REAL,vat_rate REAL,is_active INTEGER);
   CREATE TABLE batches(id INTEGER PRIMARY KEY,medicine_id INTEGER,selling_price REAL,expiry_date TEXT,quantity INTEGER);
   CREATE TABLE sales(id INTEGER PRIMARY KEY,customer_id INTEGER,user_id INTEGER,branch_id INTEGER,prescription_id INTEGER,subtotal REAL,vat_amount REAL,discount_amount REAL,total_amount REAL,payment_method TEXT,amount_paid REAL,change_amount REAL,loyalty_points_earned INTEGER,loyalty_points_redeemed INTEGER,status TEXT,notes TEXT,created_at TEXT);
   CREATE TABLE payments(id INTEGER PRIMARY KEY,sale_id INTEGER,customer_id INTEGER,amount REAL,method TEXT,reference TEXT,status TEXT,created_at TEXT);
   CREATE TABLE sale_items(id INTEGER PRIMARY KEY,sale_id INTEGER,medicine_id INTEGER,batch_id INTEGER,quantity INTEGER,unit_price REAL,discount REAL,subtotal REAL);
   CREATE TABLE inventory_adjustments(id INTEGER PRIMARY KEY,medicine_id INTEGER,batch_id INTEGER,adjustment_type TEXT,quantity INTEGER,reason TEXT,user_id INTEGER,created_at TEXT);
   INSERT INTO medicines VALUES(1,'Synthetic sample packet','Synthetic','',70,0,1);
   INSERT INTO batches VALUES(1,1,70,'2099-01-01',5);
  `);
  const db={prepare(sql){
   const make=(params=[])=>{const statement=sqlite.prepare(sql);return {first:async()=>statement.get(...params),all:async()=>({results:statement.all(...params)}),run:async()=>{const result=statement.run(...params);return {meta:{changes:result.changes,last_row_id:Number(result.lastInsertRowid)}};}};};
   return {...make(),bind:(...params)=>make(params)};
  }};
  const response=await posRoutes(request({items:[{medicine_id:1,quantity:1}],payment_method:"cash",amount_paid:70}),env,"/sale",db);
  assert.equal(response.status,201);
  const body=await response.json();assert.equal(body.status,"completed");assert.equal(body.payment_method,"cash");assert.equal(body.payment_reference,"CASH-1");assert.equal(body.amount_paid,70);
  const payment=sqlite.prepare("SELECT method,reference,status,amount FROM payments").get();
  assert.deepEqual({...payment},{method:"cash",reference:"CASH-1",status:"completed",amount:70});
  assert.equal(sqlite.prepare("SELECT quantity FROM batches WHERE id=1").get().quantity,4);
  // No M-Pesa order/transaction or synthetic provider request is ever created.
  assert.equal(sqlite.prepare("SELECT count(*) n FROM payments WHERE method='mpesa'").get().n,0);
 }finally{sqlite.close();}
});
