// Browser-only controller for a previously initialized central intent.
// Injected factory can wrap PaystackPop at a separately reviewed deployment.
// Private fixture uses a local fake SDK; no provider library or real network.
const validReference=reference=>typeof reference==="string"&&/^hzb-test-[a-f0-9-]{36}$/.test(reference);
const validCode=accessCode=>typeof accessCode==="string"&&/^(?!sk_|pk_|whsec_)[A-Za-z0-9_-]{8,128}$/.test(accessCode);
export function createSavedPopupController({getResume,createPopup,notice}){
 let opening=false,opened=false;
 const hint=()=>notice("Popup outcome is not payment confirmation. Check the saved reference.");
 function closed(){opened=false;opening=false;notice("Popup closed. No payment presumed; check the saved reference or explicitly use the saved fallback.");}
 function signalled(){opened=false;opening=false;hint();}
 async function open(reference){
  if(opening||opened)return false;
  if(!validReference(reference)){notice("Saved reference unavailable.");return false;}
  opening=true;
  try{
   const r=await getResume(reference);
   if(!r||r.mode!=="test"||r.product!=="pharmacy-pos"||r.productionEntitlement!==false||
      r.reference!==reference||r.ownerMayResume!==true||r.popupAvailable!==true||!validCode(r.accessCode)){
    notice("Popup unavailable. Check saved payment or explicitly use the saved fallback if offered.");return false;
   }
   const popup=createPopup({reference,onClose:closed,onSignal:signalled});
   if(typeof popup?.resumeTransaction!=="function")throw Error("Popup unavailable");
   // Pass only the backend-returned provider code. Never set an amount, identity or reference here.
   // Official SDK contract: const popup = new PaystackPop(); popup.resumeTransaction(accessCode).
   opened=true;
   await popup.resumeTransaction(r.accessCode);
   return true;
  }catch{
   opened=false;
   notice("Popup unavailable. No automatic checkout or payment was started; check the saved reference.");
   return false;
  }finally{opening=false;}
 }
 return {open,closed,signalled};
}
