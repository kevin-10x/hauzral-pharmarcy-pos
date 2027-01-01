import {json} from '../utils/d1.js';
// All authentication is handled by server/security/session.js.
export async function authRoutes(){return json({error:'Legacy authentication disabled'},503);}
