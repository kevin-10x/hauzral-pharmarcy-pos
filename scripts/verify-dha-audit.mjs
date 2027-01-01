// Offline independent verification. Input files contain sensitive audit metadata; protect separately.
// Usage: PHARMACY_AUDIT_KEY securely provisioned to this process, node scripts/verify-dha-audit.mjs checkpoint.json pages.json
// pages.json is an array of API page objects (or their combined event arrays). Verify from genesis through fixed checkpoint.
import {readFileSync} from 'node:fs';
import {createAudit,auditVerifyPage,auditVerifyCheckpoint} from '../server/security/dha-audit.js';
const [, ,checkpointFile,pagesFile]=process.argv;
if(!checkpointFile||!pagesFile)throw Error('Required: checkpoint and export page files');
const checkpoint=JSON.parse(readFileSync(checkpointFile,'utf8'));
const pages=JSON.parse(readFileSync(pagesFile,'utf8'));
if(!Array.isArray(pages))throw Error('Export must be an array of pages');
const a=await createAudit({id:checkpoint.installation_id,db:null,secret:null},{PHARMACY_DHA_MODE:'required-v1',PHARMACY_AUDIT_KEY:process.env.PHARMACY_AUDIT_KEY});
const expected=await auditVerifyCheckpoint(a,checkpoint);
let anchor={seq:0,digest:'0'.repeat(64)};
for(const page of pages){if(!Array.isArray(page.events))throw Error('Invalid page');anchor=await auditVerifyPage(a,page.events,anchor);}
if(anchor.seq!==expected.seq||anchor.digest!==expected.digest)throw Error('Audit export truncated, altered, misordered or mismatched with independently retained checkpoint');
console.log('PASS: independently supplied checkpoint, complete event sequence and keyed integrity verified through sequence '+anchor.seq);
