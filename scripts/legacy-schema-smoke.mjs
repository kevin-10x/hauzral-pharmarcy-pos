import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import {schemaStatements} from '../server/database/schema.js';
const db=new DatabaseSync(':memory:');
try{
 // This recreates the observed schema column differences without copying any real records.
 for(const stmt of schemaStatements){
   const legacy=stmt.replace(/^\s+(?:reorder_level INTEGER DEFAULT 10|discount_type TEXT|invoice_number TEXT|vat_rate REAL DEFAULT 16|vat_amount REAL DEFAULT 0),\n/gm,s=>{
     if(stmt.includes('CREATE TABLE IF NOT EXISTS medicines')&&s.includes('reorder_level'))return '';
     if(stmt.includes('CREATE TABLE IF NOT EXISTS sales')&&(s.includes('discount_type')||s.includes('invoice_number')))return '';
     if(stmt.includes('CREATE TABLE IF NOT EXISTS sale_items')&&(s.includes('vat_rate')||s.includes('vat_amount')))return '';
     return s;
   });
   db.exec(legacy);
 }
 db.exec("INSERT INTO users(id,username,password,full_name,role) VALUES(1,'fixture','disabled','Sample staff','cashier'); INSERT INTO sales(id,user_id,total_amount,payment_method) VALUES(100,1,90,'mpesa'); INSERT INTO sale_items(id,sale_id,medicine_id,quantity,unit_price,subtotal) VALUES(200,100,1,1,90,90);");
 const read=path=>readFileSync(new URL('../migrations/'+path,import.meta.url),'utf8');
 db.exec(read('0000_legacy_compatibility.sql'));
 for(const file of ['0001_secure_installation.sql','0002_clinical.sql','0003_inventory.sql','0004_payments.sql','0005_query_indexes.sql','0006_dha_audit.sql'])db.exec(read(file));
 assert.equal(db.prepare('SELECT total_amount FROM sales WHERE id=100').get().total_amount,90);
 assert.equal(db.prepare('SELECT invoice_number FROM sales WHERE id=100').get().invoice_number,null);
 assert.equal(db.prepare('SELECT vat_amount, vat_rate FROM sale_items WHERE id=200').get().vat_amount,null);
 assert.equal(db.prepare('SELECT COUNT(*) n FROM pharmacy_staff_access').get().n,0);
 assert.equal(db.prepare('SELECT COUNT(*) n FROM pharmacy_cash_intents').get().n,0);
 assert.equal(db.prepare('SELECT COUNT(*) n FROM pharmacy_dha_audit_events').get().n,0);
 assert(db.prepare("PRAGMA table_info(medicines)").all().some(c=>c.name==='reorder_level'));
 console.log('PASS: schema-compatible legacy migration preserves historical rows and does not create staff/payment access');
}finally{db.close()}
