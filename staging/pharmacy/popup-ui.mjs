import {createSavedPopupController} from "./popup-controller.mjs";
const form=document.getElementById("saved-popup-form");
if(form){
 const button=form.querySelector("button"),csrf=form.querySelector("[name=csrf]").value,reference=form.querySelector("[name=reference]").value;
 const notice=text=>{document.getElementById("popup-notice").textContent=text;};
 async function post(path,values){
   const r=await fetch(path,{method:"POST",credentials:"same-origin",cache:"no-store",redirect:"error",
      headers:{"Content-Type":"application/x-www-form-urlencoded"},body:new URLSearchParams({csrf,...values})});
   if(!r.ok)throw Error("Fixture request failed");
   return r.json();
 }
 // Local fixture only. The fake SDK understands the same resumeTransaction(accessCode)
 // call shape, but opens a local dialog and never requests any payment credentials.
 class SyntheticPopup {
   constructor({reference,onClose,onSignal}){this.reference=reference;this.onClose=onClose;this.onSignal=onSignal;}
   resumeTransaction(accessCode){
     if(typeof accessCode!=="string"||!/^(?!sk_|pk_|whsec_)[A-Za-z0-9_-]{8,128}$/.test(accessCode))throw Error("Fixture resume unavailable");
     const dialog=document.createElement("dialog");
     dialog.setAttribute("aria-labelledby","synthetic-popup-heading");
     const heading=document.createElement("h2");heading.id="synthetic-popup-heading";heading.textContent="Simulated Paystack Popup — no real payment";
     const description=document.createElement("p");description.textContent="This local fixture cannot send an OTP, SMS or M-Pesa prompt. In an approved real checkout the provider may request M-Pesa PIN or issuer OTP / 3-D Secure. Never enter payment credentials in Hauzral.";
     const label=document.createElement("label");label.textContent="Connectivity scenario";
     const select=document.createElement("select");for(const [v,t] of [["normal","Normal test notification"],["lost","Lost notification; verify later"]]){const option=document.createElement("option");option.value=v;option.textContent=t;select.append(option);}label.append(select);
     const complete=document.createElement("button");complete.type="button";complete.textContent="Simulate success signal";
     const close=document.createElement("button");close.type="button";close.className="quiet";close.textContent="Close simulated Popup";
     const status=document.createElement("p");status.setAttribute("role","status");
     dialog.append(heading,description,label,complete,close,status);document.body.append(dialog);
     let completed=false;
     dialog.addEventListener("close",()=>{dialog.remove();if(completed)this.onSignal();else this.onClose();},{once:true});
     close.addEventListener("click",()=>dialog.close());
     complete.addEventListener("click",async()=>{
       if(completed||complete.disabled)return;
       complete.disabled=true;close.disabled=true;
       try{
         const r=await post("/central/mock/popup-complete",{reference:this.reference,delivery:select.value});
         if(r.received!==true||r.reference!==this.reference||r.productionEntitlement!==false)throw Error("Unexpected local signal");
         completed=true;dialog.close();
       }catch{status.textContent="Signal unavailable. Close and check the saved reference; never start another payment.";close.disabled=false;}
     });
     dialog.showModal();
   }
 }
 const controller=createSavedPopupController({getResume:ref=>post("/billing/central/popup",{reference:ref}),createPopup:opts=>new SyntheticPopup(opts),notice});
 button.addEventListener("click",async event=>{event.preventDefault();button.disabled=true;try{await controller.open(reference);}finally{button.disabled=false;}});
}
