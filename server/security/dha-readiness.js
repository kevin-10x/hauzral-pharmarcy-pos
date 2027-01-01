import {json} from '../utils/d1.js';
import {auditCheckpoint,auditPage,auditedBatch} from './dha-audit.js';
const references={
  standards:'https://www.dha.go.ke/uploads/Digital_Health_Solutions_Standards_and_Guidelines_1f27d8ac8f.pdf#page=27',
  framework:'https://admin.dha.go.ke/uploads/DHA_Kenya_Digital_Health_Certification_Framework_Signed_20cad2c0a1.pdf#page=14',
  hie:'https://hie-docs.dha.go.ke/introduction',
  shr:'https://hie-docs.dha.go.ke/sharedhealthrecord/shr-records',
  erx:'https://fhir.dha.go.ke/ig/erx/use-cases.html',
  sandbox:'https://afyaconnect.dha.go.ke/get-started',
  certification:'https://certification.dha.go.ke/process'
};
const scenarios=new Set(['erx-dispense','idsr-immediate','idsr-weekly']);
const variants=new Set(['complete-fixture','missing-prerequisite']);
function exercise(scenario,variant){
  const complete=variant==='complete-fixture';
  // Internal readiness checklists only; no actual FHIR payload, clinical claim, disease code, identifier, endpoint or external network request.
  const checks=scenario==='erx-dispense'
    ? ['licensed-facility-mfl','verified-registry-patient','verified-practitioner','consent-or-authorized-basis','coded-medicine','active-valid-prescription-and-refills','verified-dispense','profile-validation']
    : ['applicable-official-reporting-sop','authorized-human-review','current-reporting-definition','verified-reporting-channel','required-data-set','case-or-aggregate-validation','delivery-acknowledgement'];
  const fixture=Object.fromEntries(checks.map((k,i)=>[k,complete||i!==checks.length-1]));
  const missing=checks.filter(k=>!fixture[k]);
  // Closed, synthetic local review workflow with de-duplication and no report payload or national identifier.
  // These are abstract fixture events, not patients, diagnoses, national codes or claims.
  const fixtureEvents=scenario==='idsr-weekly'?[{key:'synthetic-event-a',reviewed:true},{key:'synthetic-event-a',reviewed:true},{key:'synthetic-event-b',reviewed:true},{key:'synthetic-event-c',reviewed:false}]:
    scenario==='idsr-immediate'?[{key:'synthetic-alert-a',reviewed:complete}]:[];
  const unique=new Map(fixtureEvents.map(e=>[e.key,e]));
  const localMetrics=scenario==='erx-dispense'?{fixture_medication_request:'active',fixture_clinical_review:complete?'reviewed':'blocked',fixture_dispense:'not_transmitted'}:
    {fixture_unique_events:unique.size,fixture_duplicate_events:fixtureEvents.length-unique.size,fixture_human_reviewed_events:[...unique.values()].filter(e=>e.reviewed).length,fixture_waiting_review:[...unique.values()].filter(e=>!e.reviewed).length};

  return {test_case:scenario,variant,fixture_only:true,transmitted:false,external_sandbox_verified:false,
    checklist_complete:missing.length===0,missing,checklist:fixture,local_fixture_metrics:localMetrics,state:missing.length?'blocked_missing_prerequisite':'offline_fixture_complete',
    next_action:scenario==='erx-dispense'?'Confirm DHA-issued registries, consent, profiles, sandbox access and validated transport.':'Confirm MoH reporting SOP, trained responsible person, official case definitions, timing, approved channel and actual receipt requirements.',
    official_reference:scenario==='erx-dispense'?references.erx:references.framework};
}
export async function dhaApi(request,c,s,path,env){
 if(s.role!=='admin')return json({error:'Owner authorization required.'},403);
 if(request.method==='GET'&&path==='/readiness'){
   return json({certified:false,real_data_release_ready:false,hie_transmission_enabled:false,idsr_transmission_enabled:false,
     audit_required:env.PHARMACY_DHA_MODE==='required-v1',audit_active:!!c.audit,
     transport_enforced:env.PHARMACY_DHA_MODE==='required-v1',at_rest_compliance_verified:false,
     sandbox_exercises_enabled:!!c.audit&&env.PHARMACY_DHA_SANDBOX_EXERCISES==='true',
     gap_status:[
      ['ODPC registration','operator evidence required'],
      ['DPIA','operator review and signoff required'],
      ['Encryption at rest','provider/control and backup evidence required'],
      ['Encryption in transit','HTTPS application enforcement; hosting evidence required'],
      ['Immediate IDSR','offline checklist only; official workflow and reporting approval required'],
      ['Weekly IDSR','offline checklist only; official workflow and reporting approval required'],
      ['HIE connectivity','offline checklist only; real UAT onboarding and validation required'],
      ['Tamper-resistant audit','local keyed chain when configured; independent anchor, retention and review still required']
     ],references});
 }
 if(!c.audit)return json({error:'Required DHA audit configuration is unavailable.'},503);
 if(request.method==='GET'&&path==='/checkpoint')return json(await auditCheckpoint(c.audit));
 if(request.method==='GET'&&path==='/audit'){
   const u=new URL(request.url);
   if(!u.searchParams.has('through'))return json({error:'Provide the fixed checkpoint sequence through which to export.'},400);
   const after=Number(u.searchParams.get('after')??'0'),through=Number(u.searchParams.get('through')),limit=Number(u.searchParams.get('limit')??'50');
   if(!Number.isSafeInteger(after)||after<0||!Number.isSafeInteger(through)||through<after||!Number.isSafeInteger(limit)||limit<1||limit>100)return json({error:'Invalid audit range.'},400);
   return json(await auditPage(c.audit,after,through,limit));
 }
 if(request.method==='POST'&&path==='/exercise'){
   if(env.PHARMACY_DHA_SANDBOX_EXERCISES!=='true')return json({error:'Offline fixture exercises are disabled.'},503);
   const body=await request.json().catch(()=>null);
   if(!body||Object.keys(body).sort().join(',')!=='scenario,variant'||!scenarios.has(body.scenario)||!variants.has(body.variant))return json({error:'Use only the predefined synthetic exercise and variant. No patient information, identifiers, reports or destinations are accepted.'},400);
   const r=exercise(body.scenario,body.variant),reference=crypto.randomUUID();
   // A traceable audit event; the returned test artifact is explicitly offline and never a transmitted submission.
   await auditedBatch(c,'dha.exercise.'+body.scenario+'.'+body.variant,'dha',reference,[]);
   return json({...r,exercise_reference:reference,exercised_at:new Date().toISOString()});
 }
 return json({error:'No approved live HIE or IDSR transport is available.'},503);
}
