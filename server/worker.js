import { secureApi, secureResponse } from './security/secure-api.js';
export default {
  async fetch(request,env) {
    const url=new URL(request.url);
    if(env.PHARMACY_DHA_MODE==='required-v1'&&url.protocol!=='https:')return secureResponse(new Response('HTTPS required',{status:400}));
    if(url.pathname==='/api'||url.pathname.startsWith('/api/'))return secureApi(request,env);
    if(!['GET','HEAD'].includes(request.method))return secureResponse(new Response('Method not allowed',{status:405}));
    if(!env.ASSETS)return secureResponse(new Response('Not found',{status:404}));
    return secureResponse(await env.ASSETS.fetch(request));
  }
};
