import assert from 'node:assert/strict';
import {chromium} from 'playwright';
import {spawn} from 'node:child_process';
import {mkdir,writeFile} from 'node:fs/promises';
import path from 'node:path';
import {wgsToSwiss} from '../public/swiss-coordinates.js';
import {cameraHash} from '../public/camera-state.js';

const port=process.env.TEST_PORT||'3047',base=`http://127.0.0.1:${port}`,directory=path.resolve(`.local/mobile-houses-${Date.now()}`);
await mkdir(directory,{recursive:true});
const server=spawn(process.execPath,['server.mjs'],{env:{...process.env,PORT:port,FLYTASTIC_TEXTURES:directory,FLYTASTIC_OWNER_KEY:'mobile-browser-check'},windowsHide:true,stdio:['ignore','pipe','pipe']});
let browser,logs='';server.stdout.on('data',b=>logs+=b);server.stderr.on('data',b=>logs+=b);
try {
  for(let i=0;i<80;i++){try{if((await fetch(base+'/api/models')).ok)break;}catch{}await new Promise(r=>setTimeout(r,100));}
  browser=await chromium.launch({channel:'chrome',headless:true});
  const page=await browser.newPage({viewport:{width:1200,height:800}}),errors=[];page.on('pageerror',e=>errors.push(e.message));
  if(process.env.NO_PARALLEL_SHADER==='1')await page.addInitScript(()=>{const original=WebGL2RenderingContext.prototype.getExtension;WebGL2RenderingContext.prototype.getExtension=function(name){return name==='KHR_parallel_shader_compile'?null:original.call(this,name);};});
  const [east,north]=wgsToSwiss(8.7569766680246,47.23436480430264),pose={eye:[east/1000,.49,-(north/1000+.12)],yaw:Math.PI,pitch:-.5,roll:0,speed:180,destination:'interlaken'};
  const url=`${base}/?model=swisstopo&detail=1&villages=0&peaks=0${cameraHash(pose)}`;
  await page.goto(url);await page.waitForFunction(()=>window.flytastic?.nearDetail?.houses>0,null,{timeout:150000});
  await page.waitForFunction(()=>{const d=window.flytastic.nearDetail;return d.selectedTiles>0&&d.readyTiles>=d.selectedTiles&&!d.preparing;},null,{timeout:90000});
  if(process.env.NO_PARALLEL_SHADER==='1')assert.equal(await page.evaluate(()=>window.flytastic.nearDetail.shaders.mode),'native');
  await page.screenshot({path:path.join(directory,'before-selection.png')});
  let selected=false;
  for(let y=200;y<650&&!selected;y+=35)for(let x=350;x<950&&!selected;x+=35){await page.mouse.click(x,y);selected=await page.locator('#house-card').isVisible();}
  assert.ok(selected,'A normal map tap selects a visible house');
  await page.waitForTimeout(1500);await page.screenshot({path:path.join(directory,'selected-house.png')});
  await page.click('#house-texture');await page.waitForFunction(()=>window.houseWorkshop||document.getElementById('status')?.dataset.error==='true',null,{timeout:90000});
  assert.ok(await page.evaluate(()=>Boolean(window.houseWorkshop)),await page.locator('#status').textContent());
  await page.waitForFunction(()=>window.houseWorkshop.state.views.detail?.houses>0,null,{timeout:90000});
  await page.waitForFunction(()=>window.houseWorkshop.state.views.modelReady,null,{timeout:60000});
  assert.equal(await page.evaluate(()=>window.houseWorkshop.state.views.error),'');
  assert.equal(await page.locator('.cesium-viewer').count(),1);
  assert.ok(await page.evaluate(()=>window.houseWorkshop.viewer.entities.values.length)>0,'Selected face has a boundary');
  await page.setViewportSize({width:390,height:844});await page.waitForTimeout(300);await page.screenshot({path:path.join(directory,'live-editor-portrait.png')});
  await page.click('#back-to-flytastic');await page.waitForFunction(()=>window.flytastic?.ready,null,{timeout:90000});
  const returned=await page.evaluate(()=>window.flytasticSession.camera());
  for(const key of ['eye','yaw','pitch','roll'])assert.deepEqual(returned[key],pose[key],'Closing restores the original landscape camera');
  assert.deepEqual(errors,[]);
  await writeFile(path.join(directory,'report.json'),JSON.stringify({passed:true,checks:['live building tap and card','same-tab editor','single landscape preview with nearby houses','selected face boundary','portrait layout','return camera'],errors},null,2));
  console.log(`Live house selection passed. Artifacts: ${directory}`);
} catch(e){console.error(logs);throw e;} finally {await browser?.close();server.kill();}
