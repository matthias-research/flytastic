import {createHash} from 'node:crypto';

const digest=value=>createHash('sha256').update(value).digest('hex');

// Called inside the store's serialized write queue. Record a contribution
// only once the edit succeeds. Rejected and stale requests cost no quota.
export function createHouseLimits(storage,now=Date.now){
  if(!storage){
    const memory=new Map();
    storage={get:key=>memory.get(key),put:(key,times)=>memory.set(key,times)};
  }
  return async function check(kind,ip,guest){
    const login=kind==='login',window=login?900000:60000;
    const keys=['ip:'+digest(ip)];
    if(guest)keys.push('session:'+guest);
    const time=now(),updates=[];
    for(const suffix of keys){
      const key='limit:'+kind+':'+suffix;
      const times=(await storage.get(key)??[]).filter(t=>t>time-window);
      if(times.length>=10){
        const retry=Math.max(1,Math.ceil((times[0]+window-time)/1000));
        throw Object.assign(Error(login?'Zu viele Anmeldeversuche.':`10 Änderungen pro Minute. Bitte in ${retry} Sekunden erneut versuchen.`),{status:429,retry});
      }
      updates.push([key,times]);
    }
    return async()=>{
      const saved=now();
      for(const [key,times] of updates)await storage.put(key,[...times,saved]);
    };
  };
}
