// The decoder bundles are self-contained. Fetch them with the app's session
// before importing, so an authentication redirect cannot poison import(url).
const modules=new Map();
export function loadVendorModule(path) {
  const url=new URL(path,import.meta.url);
  if(url.origin!==new URL(import.meta.url).origin||!url.pathname.startsWith('/vendor/'))throw Error('Decoder bundles must use the app origin.');
  if(modules.has(url.href))return modules.get(url.href);
  const pending=(async()=>{
    let response;
    for(let attempt=0;attempt<2;attempt++) {
      try {
        response=await fetch(url,{credentials:'include',cache:'no-store',redirect:'error',signal:AbortSignal.timeout(15000)});
        if(response.ok)break;
        if(attempt===0&&(response.status===429||response.status>=500)){await response.body?.cancel();continue;}
        throw Error(`Decoder ${url.pathname}: HTTP ${response.status}. Reload the app to renew sign-in.`);
      }catch(error){
        if(attempt===0&&['TypeError','TimeoutError'].includes(error.name))continue;
        throw Error(`Could not load ${url.pathname}: ${error.message}`);
      }
    }
    const type=response.headers.get('content-type')||'';
    if(!/^(text|application)\/(java|ecma)script\b/i.test(type)) {
      await response.body?.cancel();throw Error(`Decoder ${url.pathname} returned ${type||'no content type'} instead of JavaScript. Reload the app to renew sign-in.`);
    }
    const reader=response.body.getReader(),chunks=[];let size=0;
    try {
      while(true){const {value,done}=await reader.read();if(done)break;size+=value.length;if(size>2*1024*1024)throw Error('Decoder bundle exceeds 2 MiB.');chunks.push(value);}
    }finally{await reader.cancel().catch(()=>{});reader.releaseLock();}
    const blob=URL.createObjectURL(new Blob(chunks,{type:'text/javascript'}));
    try{return await import(blob);}finally{URL.revokeObjectURL(blob);}
  })().catch(error=>{modules.delete(url.href);throw error;});
  modules.set(url.href,pending);return pending;
}
