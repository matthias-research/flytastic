import assert from 'node:assert/strict';
import {chromium} from 'playwright';
import {spawn} from 'node:child_process';
import {mkdir,writeFile,appendFile} from 'node:fs/promises';
import {wgsToSwiss} from '../public/swiss-coordinates.js';
import {cameraHash} from '../public/camera-state.js';

async function useControl(selector,method='click',value) {
  if(await page.locator('#view-options').isHidden())await page.click('#view-menu');
  return page.locator(selector)[method](value);
}

const port=process.env.TEST_PORT||'3039',base=`http://127.0.0.1:${port}`;
const server=spawn(process.execPath,['server.mjs'],{env:{...process.env,PORT:port},windowsHide:true,stdio:['ignore','pipe','pipe']});
let logs='',browser,page;server.stdout.on('data',b=>logs+=b);server.stderr.on('data',b=>logs+=b);
const errors=[],requests=[],report={};
const surface=process.env.DETAIL_SURFACE==='1';
const isDetail=u=>/swissbuildings3d|vegetation\.3d|\/vendor\/draco\//.test(u);
await mkdir('.local/near-detail',{recursive:true});
await writeFile('.local/near-detail/progress.ndjson','');
try {
  for(let i=0;i<60;i++){try{if((await fetch(`${base}/api/models`)).ok)break;}catch{}await new Promise(r=>setTimeout(r,100));}
  browser=await chromium.launch({channel:'chrome',headless:true});
  page=await browser.newPage({viewport:{width:1440,height:960},deviceScaleFactor:1});
  page.on('pageerror',e=>{errors.push(e.message);console.log('PAGE ERROR',e.message);});
  page.on('console',m=>{if(m.type()==='error')console.log('CONSOLE',m.text().slice(0,400));});
  page.on('request',r=>requests.push(r.url()));
  const [east,north]=wgsToSwiss(8.541347,47.373),pose={eye:[east/1000,.62,-north/1000],yaw:155*Math.PI/180,pitch:-.35,roll:0,speed:180,destination:'interlaken'};
  await page.goto(`${base}/?model=swisstopo&detail=0&flattened=1${cameraHash(pose)}`);
  await page.waitForFunction(()=>window.flytastic?.ready,null,{timeout:120000});
  await page.waitForTimeout(5000);
  assert.equal(requests.some(u=>/\/near-detail(?:-worker|-models|-shaders)?\.js/.test(u)||isDetail(u)),false,'Disabled detail makes no scenery renderer/worker/model requests');
  await useControl('#near-detail','check');
  if(surface)await useControl('#detail-surface','check');
  for(let i=0;i<36;i++) {
    await page.waitForTimeout(5000);const state=await page.evaluate(()=>window.flytastic);
    const snapshot=JSON.stringify({seconds:(i+1)*5,detail:state.nearDetail,error:state.error});console.log(snapshot);await appendFile('.local/near-detail/progress.ndjson',snapshot+'\n');
    if(state.nearDetail?.houses>=1&&state.nearDetail?.trees>=1)break;
  }
  report.loaded=await page.evaluate(()=>window.flytastic);
  assert.ok(report.loaded.nearDetail.houses>=1&&report.loaded.nearDetail.trees>=1,'Photo-colored houses and trees become visible');
  assert.equal(report.loaded.effectiveFlattened,true,'Released controls show nationwide scenery over ground terrain');
  assert.equal(report.loaded.detailSurface,surface,'The flight terrain preference is retained');
  await useControl('#house-debug summary');
  await page.evaluate(()=>{
    window.houseUniformChanges=[];
    const original=Cesium.CustomShader.prototype.setUniform;
    window.restoreHouseUniformCheck=()=>{Cesium.CustomShader.prototype.setUniform=original;};
    Cesium.CustomShader.prototype.setUniform=function(name,value){if(name.startsWith('u_house'))window.houseUniformChanges.push({name,value});return original.call(this,name,value);};
  });
  await useControl('#house-lights','focus');await page.locator('#house-lights').press('ArrowRight');
  assert.equal(await page.locator('#house-lights-value').textContent(),'101%');
  for(const [id,value] of [['house-lights','175'],['house-ambient','35'],['house-walls','#336699']]) {
    await page.locator(`#${id}`).evaluate((el,value)=>{el.value=value;el.dispatchEvent(new Event('input',{bubbles:true}));el.dispatchEvent(new Event('change',{bubbles:true}));},value);
  }
  await page.waitForFunction(()=>window.flytastic.nearDetail.houseAppearance?.walls==='#336699');
  assert.deepEqual(await page.evaluate(()=>window.flytastic.nearDetail.houseAppearance),{lights:1.75,ambient:.35,walls:'#336699'});
  const changes=await page.evaluate(()=>{window.restoreHouseUniformCheck();return window.houseUniformChanges;});
  assert.ok(changes.some(c=>c.name==='u_houseLights'&&c.value===1.75),'Live lights update existing house shaders');
  assert.ok(changes.some(c=>c.name==='u_houseAmbient'&&c.value===.35),'Ambient updates independently');
  assert.ok(changes.some(c=>c.name==='u_houseWalls'&&Math.abs(c.value.x-.2)<1e-6&&Math.abs(c.value.z-.6)<1e-6),'Wall picker updates GPU color');
  assert.equal(new URL(page.url()).searchParams.get('houseWalls'),'#336699');
  report.houseAppearance={liveUniforms:true,urlSaved:true};
  await page.screenshot({path:`.local/near-detail/${surface?'surface-enabled':'enabled'}.png`});
  await useControl('#fly','click');await page.waitForTimeout(1000);
  const before=await page.evaluate(()=>({pose:window.flytasticSession.camera(),active:window.flytastic.flightActive}));
  await useControl('#near-detail','uncheck');await page.waitForTimeout(1500);
  report.off=await page.evaluate(()=>window.flytastic);
  assert.equal(report.off.nearDetail.enabled,false);assert.equal(report.off.flightActive,before.active);
  const count=requests.filter(isDetail).length;
  await page.waitForTimeout(4000);
  assert.equal(requests.filter(isDetail).length,count,'No new detail requests after disabling');
  await useControl('#fly','click');
  // Preserve the user's raised-surface preference while detail temporarily uses ground.
  await useControl('#flattened','uncheck');await useControl('#near-detail','check');await page.waitForTimeout(1000);
  assert.equal(await page.evaluate(()=>window.flytastic.effectiveFlattened),true);
  assert.deepEqual(await page.evaluate(()=>window.flytastic.nearDetail.houseAppearance),{lights:1.75,ambient:.35,walls:'#336699'},'Appearance survives detail disable/enable');
  await useControl('#near-detail','uncheck');await page.waitForTimeout(1000);
  assert.equal(await page.evaluate(()=>window.flytastic.effectiveFlattened),false);
  await useControl('#flattened','check');
  // Released controls keep view-based scenery at higher altitude; holding a
  // flight key restores the lightweight near-ground activation threshold.
  pose.eye[1]=1.5;
  await page.goto(`${base}/?model=swisstopo&flattened=1&detail=1&houseLights=175&houseAmbient=35&houseWalls=%23336699${cameraHash(pose)}`);
  await page.waitForFunction(()=>window.flytastic?.ready,null,{timeout:120000});await page.waitForTimeout(4000);
  report.high=await page.evaluate(()=>window.flytastic);
  assert.equal(report.high.nearDetail.mode,'view');
  await page.keyboard.down('w');await page.waitForFunction(()=>window.flytastic.nearDetail.mode==='flight');
  assert.equal(await page.evaluate(()=>window.flytastic.nearDetail.active),true);assert.equal(await page.evaluate(()=>window.flytastic.nearDetail.radius),800);await page.keyboard.up('w');
  assert.equal(await page.locator('#house-lights').inputValue(),'175');
  assert.equal(await page.locator('#house-ambient').inputValue(),'35');
  assert.equal(await page.locator('#house-walls').inputValue(),'#336699');
  await useControl('#house-debug summary');await useControl('#house-appearance-reset','click');
  assert.equal(await page.locator('#house-lights-value').textContent(),'100%');
  assert.equal(await page.locator('#house-walls').inputValue(),'#e9e7e2');
  assert.equal(errors.length,0,errors.join('\n'));
  report.errors=errors;report.detailRequests=requests.filter(isDetail).length;
  console.log('Near detail checks passed');
} finally {
  await writeFile(`.local/near-detail/${surface?'surface-report':'report'}.json`,JSON.stringify(report,null,2));
  await browser?.close();server.kill();if(!report.loaded)console.log(logs);
}
