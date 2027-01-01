import {useEffect,useState} from 'react'
import {get,post} from '../utils/api'
import {Shield,RefreshCw,Download} from 'lucide-react'
type Readiness={certified:boolean;real_data_release_ready:boolean;audit_required:boolean;audit_active:boolean;transport_enforced:boolean;at_rest_compliance_verified:boolean;hie_transmission_enabled:boolean;idsr_transmission_enabled:boolean;sandbox_exercises_enabled:boolean;gap_status:[string,string][];references:Record<string,string>}
type Checkpoint={installation_id:string;algorithm:string;seq:number;digest:string;created_at:string;signature:string}
type Exercise={test_case:string;variant:string;fixture_only:boolean;transmitted:boolean;external_sandbox_verified:boolean;checklist_complete:boolean;missing:string[];state:string;next_action:string;exercise_reference:string;exercised_at:string}
export default function DhaReadiness(){
 const [data,setData]=useState<Readiness|null>(null),[error,setError]=useState(''),[busy,setBusy]=useState(false),[result,setResult]=useState<Exercise|null>(null),[checkpoint,setCheckpoint]=useState<Checkpoint|null>(null)
 const [scenario,setScenario]=useState('erx-dispense'),[variant,setVariant]=useState('complete-fixture')
 async function load(){setBusy(true);setError('');try{setData(await get<Readiness>('/dha/readiness'))}catch(e){setError(e instanceof Error?e.message:'Readiness unavailable');setData(null)}finally{setBusy(false)}}
 useEffect(()=>{void load()},[])
 async function run(){setBusy(true);setError('');try{setResult(await post<Exercise>('/dha/exercise',{scenario,variant}))}catch(e){setError(e instanceof Error?e.message:'Offline exercise failed')}finally{setBusy(false)}}
 async function snapshot(){setBusy(true);setError('');try{setCheckpoint(await get<Checkpoint>('/dha/checkpoint'))}catch(e){setError(e instanceof Error?e.message:'Audit checkpoint unavailable')}finally{setBusy(false)}}
 function download(){if(!checkpoint)return;const u=URL.createObjectURL(new Blob([JSON.stringify(checkpoint,null,2)],{type:'application/json'}));const a=document.createElement('a');a.href=u;a.download='dha-audit-checkpoint-'+checkpoint.seq+'.json';a.click();URL.revokeObjectURL(u)}
 return <section className="rounded-xl border border-emerald-200 bg-white p-5 space-y-4" aria-label="DHA readiness">
  <div className="flex flex-wrap items-start justify-between gap-3"><div><h3 className="flex items-center gap-2 text-lg font-semibold text-slate-900"><Shield className="w-5 h-5 text-emerald-700"/> Kenya DHA readiness</h3><p className="text-sm text-slate-600">Internal evidence and offline checks. Not DHA certification.</p></div><button onClick={load} disabled={busy} className="flex items-center gap-1 rounded-lg border px-3 py-2 text-sm"><RefreshCw className="w-4 h-4"/> Refresh</button></div>
  <p className="rounded-lg bg-amber-50 p-3 text-sm font-medium text-amber-900">Live HIE and IDSR transmission are disabled. Do not enter, import or submit real health records for these exercises.</p>
  {error&&<p role="alert" className="rounded bg-red-50 p-3 text-sm text-red-800">{error}</p>}
  {data&&<>
   <div className="grid grid-cols-1 sm:grid-cols-2 gap-2 text-sm">{data.gap_status.map(([name,status])=><div key={name} className="rounded-lg border bg-slate-50 p-3"><strong>{name}</strong><p className="mt-1 text-slate-600">{status}</p></div>)}</div>
   <div className="rounded-lg border p-3 space-y-2 text-sm"><strong>Audit journal</strong><p>Required mode: {data.audit_required?'yes':'no'}. Local chain: {data.audit_active?'configured':'not configured'}. Independent retention and integrity validation are still required.</p><button disabled={busy||!data.audit_active} onClick={snapshot} className="rounded bg-slate-100 px-3 py-2 disabled:opacity-50">Generate signed checkpoint</button>
    {checkpoint&&<div className="space-y-2"><p>Sequence {checkpoint.seq} · {checkpoint.created_at}</p><p className="break-all font-mono text-xs">{checkpoint.digest}</p><button onClick={download} className="flex items-center gap-1 rounded bg-slate-100 px-3 py-2"><Download className="w-4 h-4"/> Save checkpoint to protected evidence store</button><p className="text-xs text-slate-600">A locally signed checkpoint is not an independent immutable anchor until saved separately.</p></div>}
   </div>
   <div className="rounded-lg border p-3 space-y-2 text-sm"><strong>Offline workflow exercise</strong><p>Predefined synthetic checklists only, no patient input or transmission. Completing a fixture does not validate the official sandbox.</p><div className="flex flex-wrap gap-2"><select aria-label="Synthetic workflow" value={scenario} onChange={e=>setScenario(e.target.value)} className="rounded-lg border p-2"><option value="erx-dispense">ePrescription dispensing</option><option value="idsr-immediate">Immediate IDSR</option><option value="idsr-weekly">Weekly IDSR</option></select><select aria-label="Fixture variant" value={variant} onChange={e=>setVariant(e.target.value)} className="rounded-lg border p-2"><option value="complete-fixture">Complete fictional checklist</option><option value="missing-prerequisite">Missing prerequisite (blocked)</option></select><button disabled={busy||!data.sandbox_exercises_enabled} onClick={run} className="rounded bg-emerald-700 text-white px-3 py-2 disabled:opacity-50">Run local fixture</button></div>
    {result&&<div className="bg-slate-50 rounded p-3"><p className="font-semibold">{result.checklist_complete?'Offline checklist complete':'Blocked: missing prerequisite'} · Not transmitted</p><p>Reference: {result.exercise_reference}</p><p>{result.missing.length?'Missing: '+result.missing.join(', '):result.next_action}</p><p className="text-xs">Official sandbox verification: not performed.</p></div>}
   </div>
   <div className="flex flex-wrap gap-3 text-sm">{Object.entries(data.references).map(([label,url])=><a key={label} href={url} target="_blank" rel="noreferrer noopener" className="text-emerald-700 underline">{label.toUpperCase()}</a>)}</div>
  </>}
 </section>
}
