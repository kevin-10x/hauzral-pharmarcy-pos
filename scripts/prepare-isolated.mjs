// By design this only prints SQL for a fresh synthetic local D1 QA fixture.
import {schemaStatements} from '../server/database/schema.js';
import {readFileSync} from 'node:fs';
import {hashPassword} from '../server/security/password.js';
const password='pharmacy-only-local-fixture-2027';
const hashed=await hashPassword(password);
const q=s=>"'"+s.replaceAll("'","''")+"'";
const migration=['0001_secure_installation','0002_clinical','0003_inventory','0004_payments','0005_query_indexes','0006_dha_audit'].map(n=>readFileSync(new URL('../migrations/'+n+'.sql',import.meta.url),'utf8')).join('\n');
console.log(schemaStatements.join(';\n')+';\n'+migration);
console.log(`INSERT INTO pharmacy_installation(singleton,installation_id,schema_version,enabled) VALUES(1,'pharmacy-isolated-local',1,1);
INSERT INTO users(id,username,password,full_name,role,is_active) VALUES(1,'fixture-cashier',${q(hashed)},'Synthetic Cashier','cashier',1),(2,'fixture-admin',${q(hashed)},'Synthetic Owner','admin',1),(3,'fixture-pharmacist',${q(hashed)},'Synthetic Pharmacist','pharmacist',1);
INSERT INTO pharmacy_staff_access(user_id,installation_id,enrolled_at) VALUES(1,'pharmacy-isolated-local',1),(2,'pharmacy-isolated-local',1),(3,'pharmacy-isolated-local',1);
INSERT INTO branches(id,name,is_active) VALUES(1,'Fictional branch',1);
INSERT INTO medicines(id,brand_name,generic_name,default_selling_price,purchase_price,vat_rate,prescription_required,controlled_drug,is_active) VALUES(1,'Sample Packet','Synthetic',70,20,0,0,0,1),(2,'Example RX','Synthetic',10,2,0,1,0,1);
INSERT INTO batches(id,medicine_id,batch_number,quantity,initial_quantity,purchase_price,selling_price,expiry_date,branch_id,status) VALUES(1,1,'FIXTURE1',12,12,20,70,'2099-12-31',1,'active'),(2,2,'FIXTURE-RX',5,5,2,10,'2099-12-31',1,'active');
INSERT INTO customers(id,name,medical_notes,allergies) VALUES(1,'Synthetic Sample','Fictional note only','Fictional allergy');
-- historical old simulation: intentionally excluded from secure current receipts.
INSERT INTO sales(id,user_id,branch_id,total_amount,payment_method,amount_paid,status) VALUES(999,1,1,70,'mpesa',70,'completed');
`);
