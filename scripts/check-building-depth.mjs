import assert from 'node:assert/strict';
import {chromium} from 'playwright';
import {spawn} from 'node:child_process';
import {mkdir,writeFile} from 'node:fs/promises';
import path from 'node:path';
import {wgsToSwiss} from '../public/swiss-coordinates.js';
import {cameraHash} from '../public/camera-state.js';

const port=process.env.TEST_PORT||'3049',base=`http://127.0.0.1:${port}`,directory=path.resolve('.local/building-depth-test-'+Date.now());
await mkdir(directory,{recursive:true});let server,browser,logs='';const errors=[];
try{
  server=spawn(process.execPath,['server.mjs'],{env:{...process.env,PORT:port,FLYTASTIC_TEXTURES:path.join(directory,'houses')},windowsHide:true,stdio:['ignore','pipe','pipe']});
  server.stdout.on('data',b=>logs+=b);server.stderr.on('data',b=>logs+=b);
  for(let i=0;i<80;i++){try{if((await fetch(base+'/api/models')).ok)break;}catch{}await new Promise(r=>setTimeout(r,100));}
  browser=await chromium.launch({channel:'chrome',headless:true});const page=await browser.newPage({viewport:{width:1440,height:960}});
  page.on('pageerror',e=>errors.push(e.message));
  const [east,north]=wgsToSwiss(8.5484,47.3647),pose={eye:[east/1000,.58,-north/1000],yaw:300*Math.PI/180,pitch:-.8,roll:0,speed:180,destination:'interlaken'};
  await page.goto(base+'/?model=swisstopo&detail=1&flattened=1'+cameraHash(pose));
  await page.waitForFunction(()=>window.flytastic?.nearDetail?.houses>3,null,{timeout:90000});await page.waitForTimeout(6000);
  const camera=await page.evaluate(()=>window.flytasticSession.camera());
  assert.equal(await page.evaluate(()=>window.flytastic.ambientOcclusion.enabled),true);
  assert.equal(await page.evaluate(()=>window.flytastic.ambientOcclusion.depthCorrected),true);
  const samples=[];
  async function option(id,enabled){
    await page.click('#view-menu');
    if(!await page.locator('#debug-panel').evaluate(el=>el.open))await page.click('#debug-panel > summary');
    await page.locator('#'+id).setChecked(enabled);await page.click('#view-menu');await page.waitForTimeout(600);
  }
  for(const enabled of [false,true,false,true]){
    await option('ambient-occlusion',enabled);await page.waitForFunction(enabled=>window.flytastic.ambientOcclusion.enabled===enabled,enabled);
    const frames=await page.evaluate(async()=>{const frames=[];let last;await new Promise(resolve=>{const start=performance.now();function tick(now){if(last)frames.push(now-last);last=now;if(now-start>1800)resolve();else requestAnimationFrame(tick);}requestAnimationFrame(tick);});frames.sort((a,b)=>a-b);return {median:frames[Math.floor(frames.length*.5)],p95:frames[Math.floor(frames.length*.95)]};});
    samples.push({enabled,...frames});await page.screenshot({path:path.join(directory,enabled?'ao-on.png':'ao-off.png')});
  }
  assert.equal(new URL(page.url()).searchParams.get('ao'),'1');
  await option('building-materials',false);assert.equal(await page.evaluate(()=>window.flytastic.materialDetail),false);
  assert.equal(new URL(page.url()).searchParams.get('materials'),'0');
  await option('building-materials',true);assert.equal(await page.evaluate(()=>window.flytastic.materialDetail),true);
  assert.deepEqual(await page.evaluate(()=>window.flytasticSession.camera()),camera,'Lighting switches preserve the camera');
  assert.equal(await page.evaluate(()=>window.flytastic.error),'');assert.equal(await page.evaluate(()=>window.flytastic.glError),0);
  await page.reload();await page.waitForFunction(()=>window.flytastic?.ready,null,{timeout:60000});
  assert.equal(await page.locator('#ambient-occlusion').isChecked(),true);assert.equal(await page.locator('#building-materials').isChecked(),true);
  assert.deepEqual(errors,[]);await writeFile(path.join(directory,'report.json'),JSON.stringify({samples,errors},null,2));
  console.log('Building depth checks passed: AO/material toggles, URL persistence, camera preservation and clean GPU rendering. '+JSON.stringify(samples));
}catch(e){console.error(logs);throw e;}finally{await browser?.close();server?.kill();}
