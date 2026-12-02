import {createHmac,randomBytes,timingSafeEqual,createHash} from 'node:crypto';

export const ownerCookie='__Host-flytastic_owner',guestCookie='__Host-flytastic_guest';
const signature=(value,secret)=>createHmac('sha256',secret).update(value).digest('base64url');
export function equalSecret(a,b) {
  if(typeof a!=='string'||typeof b!=='string')return false;
  return timingSafeEqual(createHash('sha256').update(a).digest(),createHash('sha256').update(b).digest());
}
export function issueToken(kind,secret,lifetime=86400) {
  const value=Buffer.from(JSON.stringify({kind,id:randomBytes(24).toString('hex'),expires:Date.now()+lifetime*1000})).toString('base64url');
  return value+'.'+signature(value,secret);
}
export function readToken(request,name,kind,secret) {
  if(!secret)return null;
  const encoded=request.headers.get('cookie')?.split(';').map(p=>p.trim()).find(p=>p.startsWith(name+'='))?.slice(name.length+1);
  if(!encoded||encoded.length>1024)return null;
  const [value,sig,...extra]=encoded.split('.');
  if(extra.length||!sig||!equalSecret(sig,signature(value,secret)))return null;
  try{const payload=JSON.parse(Buffer.from(value,'base64url').toString());return payload.kind===kind&&payload.expires>Date.now()?payload:null;}catch{return null;}
}
export const cookie=(name,value,lifetime=86400)=>`${name}=${value}; HttpOnly; Secure; SameSite=Lax; Path=/; Max-Age=${lifetime}`;
