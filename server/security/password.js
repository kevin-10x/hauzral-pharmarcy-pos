import {scrypt} from 'node:crypto';
const N=32768,R=8,P=3;
const FORMAT=/^scrypt\$32768\$8\$3\$([a-f0-9]{32})\$([a-f0-9]{64})$/;
const encoder=new TextEncoder();
const toHex=bytes=>Array.from(new Uint8Array(bytes),b=>b.toString(16).padStart(2,'0')).join('');
const fromHex=hex=>Uint8Array.from(hex.match(/../g),h=>parseInt(h,16));
// OWASP's standard scrypt configuration: 32 MiB memory, r=8, p=3.
// The hosted Worker rejected 600000-round PBKDF2; native scrypt at this cost passed on QA.
async function derive(password,salt){
  return new Uint8Array(await new Promise((resolve,reject)=>scrypt(password,salt,32,{N,r:R,p:P,maxmem:64*1024*1024},(error,derived)=>error?reject(error):resolve(derived))));
}
export async function hashPassword(password){
  if(typeof password!=='string'||password.length<12||encoder.encode(password).length>72)throw Error('Password length invalid');
  const salt=crypto.getRandomValues(new Uint8Array(16));
  return 'scrypt$'+N+'$'+R+'$'+P+'$'+toHex(salt)+'$'+toHex(await derive(password,salt));
}
export async function verifyPassword(password,stored){
  if(typeof password!=='string'||encoder.encode(password).length>72)return false;
  const match=typeof stored==='string'?stored.match(FORMAT):null;
  const expected=match?fromHex(match[2]):new Uint8Array(32);
  const actual=await derive(password,match?fromHex(match[1]):new Uint8Array(16));
  let diff=0;for(let i=0;i<32;i++)diff|=actual[i]^expected[i];
  return Boolean(match)&&diff===0;
}
