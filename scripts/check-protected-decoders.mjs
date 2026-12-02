import assert from 'node:assert/strict';
import {chromium} from 'playwright';
import {spawn} from 'node:child_process';
import {mkdir,writeFile} from 'node:fs/promises';
import path from 'node:path';

const port=process.env.TEST_PORT||'3051',base=`http://127.0.0.1:${port}`,directory=path.resolve(`.local/protected-decoders-${Date.now()}`);
await mkdir(directory,{recursive:true});let browser,logs='';
const server=spawn(process.execPath,['server.mjs'],{env:{...process.env,PORT:port,FLYTASTIC_TEXTURES:directory,FLYTASTIC_OWNER_KEY:'decoder-check'},windowsHide:true,stdio:['ignore','pipe','pipe']});
server.stdout.on('data',b=>logs+=b);server.stderr.on('data',b=>logs+=b);
try {
  for(let i=0;i<80;i++){try{if((await fetch(base+'/api/models')).ok)break;}catch{}await new Promise(r=>setTimeout(r,100));}
  browser=await chromium.launch({channel:'chrome',headless:true});
  const context=await browser.newContext(),page=await context.newPage(),errors=[];page.on('pageerror',e=>errors.push(e.message));
  await context.addCookies([{name:'preview_session',value:'decoder-test',url:base,httpOnly:true,sameSite:'Lax'}]);
  await context.route(base+'/decoder-check.html',r=>r.fulfill({contentType:'text/html',body:'<!doctype html><title>Decoder QA</title>'}));
  const workerSource=`import {loadVendorModule} from '/vendor-modules.js';
    self.onmessage=async({data})=>{try {
      if(data==='direct'){try{await import('/vendor/geotiff/geotiff.js');self.postMessage({unexpected:true});}catch(e){self.postMessage({blocked:true});}return;}
      if(data==='html'){try{await loadVendorModule('/vendor/geotiff/geotiff.js');self.postMessage({unexpected:true});}catch(e){self.postMessage({error:e.message});}return;}
      const [a,b]=await Promise.all([loadVendorModule('/vendor/geotiff/geotiff.js'),loadVendorModule('/vendor/geotiff/geotiff.js')]);
      const {default:create}=await loadVendorModule('/vendor/draco/decoder.js');
      const wasmBinary=await (await fetch('/vendor/draco/decoder.wasm',{credentials:'same-origin'})).arrayBuffer();
      const decoder=await create({wasmBinary}),instance=new decoder.Decoder();decoder.destroy(instance);
      self.postMessage({geoTiff:typeof GeoTIFF.fromUrl==='function',draco:typeof decoder.Decoder==='function',deduplicated:a===b});
    }catch(e){self.postMessage({failure:e.message});}};`;
  await context.route(base+'/decoder-check-worker.js',r=>r.fulfill({contentType:'text/javascript',body:workerSource}));
  let phase='direct',directBlocked=0,retried=false;const fetched=[];
  await context.route(base+'/vendor/**',async route=>{
    const request=route.request();
    if(!request.headers().cookie?.includes('preview_session=decoder-test'))return route.fulfill({status:401,contentType:'text/html',body:'Sign in'});
    if(request.resourceType()==='script'){directBlocked++;return route.fulfill({status:403,body:'Protected module import'});}
    fetched.push({path:new URL(request.url()).pathname,cookie:true});
    if(request.url().endsWith('/geotiff.js')) {
      if(phase==='html')return route.fulfill({contentType:'text/html',body:'<title>Sign in</title>'});
      if(!retried){retried=true;return route.fulfill({status:503,body:'temporary failure'});}
    }
    return route.continue();
  });
  await page.goto(base+'/decoder-check.html');
  await page.evaluate(()=>{window.decoderWorker=new Worker('/decoder-check-worker.js',{type:'module',credentials:'same-origin'});window.runDecoderCheck=command=>new Promise((resolve,reject)=>{decoderWorker.onmessage=e=>resolve(e.data);decoderWorker.onerror=e=>reject(Error(e.message));decoderWorker.postMessage(command);});});
  assert.equal((await page.evaluate(()=>runDecoderCheck('direct'))).blocked,true);
  phase='html';const bad=await page.evaluate(()=>runDecoderCheck('html'));assert.match(bad.error,/instead of JavaScript/);
  phase='valid';const result=await page.evaluate(()=>runDecoderCheck('load'));assert.deepEqual(result,{geoTiff:true,draco:true,deduplicated:true});
  assert.equal(directBlocked,1);assert.equal(fetched.filter(r=>r.path==='/vendor/geotiff/geotiff.js').length,3,'HTML failure is evicted and a transient fetch retries once');
  await context.clearCookies();const denied=await page.evaluate(async()=>{const r=await fetch('/vendor/draco/decoder.js?unauthenticated=1',{cache:'no-store'});return r.status;});assert.equal(denied,401);
  assert.deepEqual(errors,[]);await writeFile(path.join(directory,'report.json'),JSON.stringify({passed:true,checks:['protected worker decoder loading','HTML login response rejection','failed import cache recovery','temporary failure retry','concurrent request deduplication','real Draco WASM initialization','GeoTIFF exports','unauthenticated access denied'],result},null,2));
  console.log(`Protected decoder checks passed. Artifacts: ${directory}`);
} catch(e){console.error(logs);throw e;} finally {await browser?.close();server.kill();}
