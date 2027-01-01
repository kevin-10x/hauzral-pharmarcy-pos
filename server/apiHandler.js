import { secureApi } from './security/secure-api.js';
export async function handleApiRequest(req,res){
  try{
    const host=req.headers.host||'127.0.0.1:3000';
    // The local application never connects directly to Cloudflare D1. An isolated DB adapter must be explicitly supplied.
    let db;
    if(process.env.PHARMACY_LOCAL_DB==='isolated'){
      const {db:isolated}=await import('./security/local-db.js');db=isolated;
    }
    const headers=new Headers();
    for(const [k,v] of Object.entries(req.headers))if(v!==undefined)headers.set(k,Array.isArray(v)?v.join(','):String(v));
    let body;
    if(!['GET','HEAD','OPTIONS'].includes(req.method)){
      if(req.body!==undefined)body=JSON.stringify(req.body);
      else{const chunks=[];let size=0;for await(const chunk of req){size+=chunk.length;if(size>262144){res.writeHead(413);res.end();return;}chunks.push(chunk);}body=Buffer.concat(chunks);}
    }
    const r=new Request(new URL(req.url,(req.socket?.encrypted?'https://':'http://')+host),{method:req.method,headers,...(body!==undefined?{body}:{})});
    const response=await secureApi(r,{PHARMACY_MODE:process.env.PHARMACY_MODE,PHARMACY_INSTALLATION_ID:process.env.PHARMACY_INSTALLATION_ID,PHARMACY_SECURITY_KEY:process.env.PHARMACY_SECURITY_KEY,PHARMACY_DHA_MODE:process.env.PHARMACY_DHA_MODE,PHARMACY_AUDIT_KEY:process.env.PHARMACY_AUDIT_KEY,PHARMACY_DHA_SANDBOX_EXERCISES:process.env.PHARMACY_DHA_SANDBOX_EXERCISES,DB:db});
    res.writeHead(response.status,Object.fromEntries(response.headers));res.end(Buffer.from(await response.arrayBuffer()));
  }catch{res.writeHead(503,{'Content-Type':'application/json','Cache-Control':'no-store'});res.end(JSON.stringify({error:'Local secure pharmacy unavailable.'}));}
}
