import { useEffect, useRef, useState } from 'react'
import { get, post } from '../utils/api'
import { formatKSh } from '../utils/clinical'
type CheckoutView = {
  pending: boolean
  reference?: string
  status?: 'creating'|'pending'|'uncertain'|'completed'|'paid_review'|'released'|'late_paid_review'|'reconciliation_required'
  total?: number
  checkout_url?: string|null
  receipt?: any
}
type Review={reference:string,status:string,total_minor:number,channel:string,provider_id:string|null}
type Props={
  method:string, items:{medicine_id:number,quantity:number}[], total:number, discount:number, discountType:'amount'|'percent',
  linked:boolean, cashPending:boolean, userId:number, branchId:number|null, canManage:boolean, onReceipt:(result:any)=>void,
  onAvailable:(v:boolean)=>void, onBlocking:(v:boolean)=>void,
}
function checkoutLink(value?:string|null){
  try { const u=new URL(value||'');return u.protocol==='https:'&&u.hostname==='checkout.paystack.com'&&!u.username&&!u.password&&!u.port&&/^\/[A-Za-z0-9_-]{4,200}$/.test(u.pathname)&&!u.search&&!u.hash?u.href:null }
  catch {return null}
}
export default function RetailCheckout(p:Props){
  const [available,setAvailable]=useState(false),[state,setState]=useState<CheckoutView|null>(null)
  const [payer,setPayer]=useState(''),[consent,setConsent]=useState(false)
  const [busy,setBusy]=useState(false),[error,setError]=useState('')
  const [reviews,setReviews]=useState<Review[]|null>(null)
  const requestId=useRef<string|null>(null)
  const choice=p.method==='mpesa'||p.method==='card'
  const storageKey='hauzral_retail_reference_'+p.userId
  const accept=(v:CheckoutView)=>{
    setState(v)
    const blocks=!!v.reference&&!['released','late_paid_review','reconciliation_required'].includes(v.status||'')
    p.onBlocking(blocks)
    try{if(v.reference&&blocks)sessionStorage.setItem(storageKey,v.reference);else sessionStorage.removeItem(storageKey)}catch{}
    if(v.reference){setPayer('');setConsent(false);requestId.current=null}
  }
  const recover=async()=>{
    let saved:string|null=null
    try{saved=sessionStorage.getItem(storageKey)}catch{}
    const current=await get<CheckoutView>('/retail/current')
    setAvailable(true);p.onAvailable(true)
    if(current.reference){accept(current);return}
    if(saved&&/^hp-retail-[a-f0-9]{32}$/.test(saved)){
      try{accept(await get<CheckoutView>('/retail/status/'+saved));return}catch{}
    }
    accept(current)
  }
  useEffect(()=>{
    let mounted=true
    recover().catch(()=>{if(mounted){setAvailable(false);p.onAvailable(false)}})
    return ()=>{mounted=false}
  },[p.userId])
  const begin=async()=>{
    if(busy||state?.reference||p.cashPending||p.linked||!p.items.length||!consent||!p.branchId)return
    setBusy(true);setError('')
    if(!requestId.current)requestId.current=crypto.randomUUID()
    try{
      const v=await post<CheckoutView>('/retail/initialize',{client_request_id:requestId.current,payer_email:payer,payer_consent:consent,
        items:p.items,total:p.total,expected_total:p.total,payment_method:p.method,discount:p.discount,discount_type:p.discountType,branch_id:p.branchId})
      accept(v)
    }catch(err){
      setError(err instanceof Error?err.message:'Payment request not confirmed. Recover before retrying.')
      try{await recover()}catch{p.onBlocking(true)}
    }finally{setBusy(false)}
  }
  const verify=async()=>{
    if(!state?.reference||busy)return
    setBusy(true);setError('')
    try{accept(await post<CheckoutView>('/retail/verify/'+state.reference,{}))}
    catch(err){setError(err instanceof Error?err.message:'Provider result not confirmed. Do not charge again.')}
    finally{setBusy(false)}
  }
  const showReceipt=async()=>{
    if(state?.status!=='completed'||!state.receipt?.provider_verified)return
    const receipt=state.receipt,ref=state.reference
    try{
      p.onReceipt(receipt)
      const v=await post<CheckoutView>('/retail/ack/'+ref,{})
      if(v.status!=='completed')throw Error('Receipt moved into review. Contact manager.')
      setState(null);p.onBlocking(false)
      try{sessionStorage.removeItem(storageKey)}catch{}
    }catch(err){setError(err instanceof Error?err.message:'Receipt review not completed.')}
  }
  const loadReviews=async()=>{setBusy(true);setError('');try{setReviews(await get<Review[]>('/retail/reconciliation'))}catch(err){setError(err instanceof Error?err.message:'Could not load review.')}finally{setBusy(false)}}
  const release=async(ref:string)=>{
    if(!window.confirm('Release this reserved stock only if Paystack verifies a failed, abandoned or reversed payment? Any later successful payment requires manual reconciliation.'))return
    setBusy(true);setError('')
    try{await post('/retail/release/'+ref,{confirm_release:true});await loadReviews();await recover()}
    catch(err){setError(err instanceof Error?err.message:'Release not confirmed.')}
    finally{setBusy(false)}
  }
  const link=checkoutLink(state?.checkout_url)
  if(!available&&!state?.reference&&!choice)return null
  return <aside className="max-h-72 shrink-0 overflow-auto border-b border-emerald-200 bg-emerald-50 p-3 text-sm print:hidden">
    <div className="flex flex-wrap items-center gap-2"><b>Merchant Paystack Checkout (KES)</b>
      <button type="button" className="ml-auto rounded border bg-white px-2 py-1" disabled={busy} onClick={()=>recover().catch(e=>setError(e.message))}>Recover current payment</button>
      {p.canManage&&available&&<button type="button" className="rounded border bg-white px-2 py-1" disabled={busy} onClick={loadReviews}>Reconciliation</button>}
    </div>
    {error&&<p role="alert" className="mt-2 text-red-900">{error}</p>}
    {!available&&<p className="text-amber-900">Live merchant checkout unavailable. No payment confirmation is simulated.</p>}
    {state?.reference?<div className="mt-2 space-y-1">
      <p className="break-all">Reference {state.reference} · {formatKSh(state.total||0)}</p>
      {state.status==='completed'&&!state.receipt?.reconciliation_required?<button type="button" className="rounded bg-emerald-700 px-3 py-2 text-white" onClick={showReceipt}>View verified receipt and close</button>:
       state.status==='released'||state.status==='late_paid_review'||state.status==='reconciliation_required'?<div><p className="font-semibold text-amber-900">This checkout is closed or under reconciliation. Do not collect again without manager review.</p><button type="button" className="rounded border bg-white px-2 py-1" onClick={()=>{setState(null);p.onBlocking(false);try{sessionStorage.removeItem(storageKey)}catch{}}}>Close reviewed reference</button></div>:
       <>
        <p className="text-amber-900">{state.status==='paid_review'?'Payment requires administrator review before goods may be released.':'Awaiting server verification. Stock is reserved; do not initiate another payment or release goods.'}</p>
        {link&&<a href={link} target="_blank" rel="noopener noreferrer" className="inline-block rounded bg-emerald-700 px-3 py-2 text-white">Open secure Paystack checkout</a>}
        <button type="button" className="ml-2 rounded border bg-white px-3 py-2" disabled={busy} onClick={verify}>{busy?'Checking…':'Check payment with Paystack'}</button>
       </>}
    </div>:choice&&available?<div className="mt-2 flex flex-wrap items-end gap-2">
      <label className="flex flex-col">Payer receipt email <input type="email" className="rounded border bg-white p-2" value={payer} onChange={e=>{setPayer(e.target.value);setConsent(false)}} autoComplete="off"/></label>
      <label className="flex max-w-lg items-center gap-2"><input type="checkbox" checked={consent} onChange={e=>setConsent(e.target.checked)}/> Payer agrees to share their receipt email and total with Paystack. No clinical details are sent.</label>
      <button className="rounded bg-emerald-700 p-2 text-white disabled:opacity-50" type="button" onClick={begin} disabled={busy||!consent||!payer||!p.items.length||p.linked||p.cashPending}>{busy?'Preparing…':'Prepare '+(p.method==='mpesa'?'M-Pesa':'card')+' checkout'}</button>
      {(p.linked||p.cashPending)&&<p className="text-amber-900">Only unlinked OTC carts without another unresolved cash receipt are eligible.</p>}
      <p className="w-full text-xs">Paystack handles any phone prompt, PIN, card security or OTP. This POS never asks for those credentials.</p>
    </div>:null}
    {reviews&&p.canManage&&<div className="mt-2 space-y-2"><div className="flex justify-between"><b>Merchant review queue</b><button type="button" onClick={()=>setReviews(null)}>Close</button></div>
      {reviews.length===0&&<p>No outstanding merchant reviews.</p>}
      {reviews.map(r=><div key={r.reference} className="break-all rounded border bg-white p-2 text-xs"><p>{r.reference} • {r.status} • {formatKSh(r.total_minor/100)}</p>
        {['creating','pending','uncertain'].includes(r.status)&&<button type="button" disabled={busy} className="mt-1 rounded border px-2 py-1" onClick={()=>release(r.reference)}>Verify non-success and release reservation</button>}
        {!['creating','pending','uncertain'].includes(r.status)&&<p>Resolve using merchant dashboard and audit records. No automatic refund or stock restoration.</p>}
      </div>)}
    </div>}
  </aside>
}
