const COST=600000;
const FORMAT=/^pbkdf2-sha256\$600000\$([a-f0-9]{32})\$([a-f0-9]{64})$/;
const encoder=new TextEncoder();
const toHex=bytes=>Array.from(new Uint8Array(bytes),b=>b.toString(16).padStart(2,'0')).join('');
const fromHex=hex=>Uint8Array.from(hex.match(/../g),h=>parseInt(h,16));
async function derive(password,salt){
  const key=await crypto.subtle.importKey('raw',encoder.encode(password),'PBKDF2',false,['deriveBits']);
  return new Uint8Array(await crypto.subtle.deriveBits({name:'PBKDF2',salt,hash:'SHA-256',iterations:COST},key,256));
}
export async function hashPassword(password){
  if(typeof password!=='string'||password.length<12||encoder.encode(password).length>72)throw Error('Password length invalid');
  const salt=crypto.getRandomValues(new Uint8Array(16));
  return 'pbkdf2-sha256$'+COST+'$'+toHex(salt)+'$'+toHex(await derive(password,salt));
}
export async function verifyPassword(password,stored){
  if(typeof password!=='string'||encoder.encode(password).length>72)return false;
  const match=typeof stored==='string'?stored.match(FORMAT):null;
  // Always derive for unknown/malformed accounts to avoid a timing distinction.
  const expected=match?fromHex(match[2]):new Uint8Array(32);
  const actual=await derive(password,match?fromHex(match[1]):new Uint8Array(16));
  let diff=0;for(let i=0;i<32;i++)diff|=actual[i]^expected[i];
  return Boolean(match)&&diff===0;
}
