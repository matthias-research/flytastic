import assert from 'node:assert/strict';
import {chromium} from 'playwright';
import {spawn} from 'node:child_process';
import {mkdir,readFile,writeFile} from 'node:fs/promises';
import path from 'node:path';
import {wgsToSwiss} from '../public/swiss-coordinates.js';
import {cameraHash} from '../public/camera-state.js';

const port=process.env.TEST_PORT||'3051',base=`http://127.0.0.1:${port}`,directory=path.resolve('.local/view-streaming-'+Date.now());
await mkdir(directory,{recursive:true});let server,browser,logs='';const errors=[],consoleErrors=[];
try{
  server=spawn(process.execPath,['server.mjs'],{env:{...process.env,PORT:port,FLYTASTIC_TEXTURES:path.join(directory,'houses')},windowsHide:true,stdio:['ignore','pipe','pipe']});
  server.stdout.on('data',b=>logs+=b);server.stderr.on('data',b=>logs+=b);
  for(let i=0;i<80;i++){try{if((await fetch(base+'/api/models')).ok)break;}catch{}await new Promise(r=>setTimeout(r,100));}
  browser=await chromium.launch({channel:'chrome',headless:true});const page=await browser.newPage({viewport:{width:1440,height:960}});
  await page.route('**/favicon.ico',route=>route.fulfill({status:204,body:''}));
  await page.route('**/renderers/cesium.js',async route=>{
    const source=await readFile('public/renderers/cesium.js','utf8');
    await route.fulfill({contentType:'text/javascript',body:source.replace('      viewer.scene.screenSpaceCameraController.enableInputs=false;','      window.streamingTest={viewer,pick:(x,y)=>viewShown?viewDetail?.pickHouse(x,y):detail?.pickHouse(x,y)};\n      viewer.scene.screenSpaceCameraController.enableInputs=false;')});
  });
  page.on('pageerror',e=>{errors.push(e.message);console.log('PAGE ERROR',e.message);});
  page.on('console',m=>{if(m.type()==='error'){consoleErrors.push(m.text().slice(0,500));console.log('CONSOLE',m.text().slice(0,500));}});
  const [east,north]=wgsToSwiss(8.541347,47.373),pose={eye:[east/1000,.62,-north/1000],yaw:155*Math.PI/180,pitch:-.24,roll:0,speed:180,destination:'interlaken'};
  await page.goto(base+'/?model=swisstopo&detail=1&flattened=1'+cameraHash(pose));
  for(let i=0;i<18;i++){
    await page.waitForTimeout(4000);const state=await page.evaluate(()=>window.flytastic);console.log(JSON.stringify({seconds:(i+1)*4,detail:state?.nearDetail,error:state?.error}));
    if(state?.nearDetail?.visible&&state.nearDetail.houses>0&&state.nearDetail.trees>0&&state.nearDetail.farthestVisibleMeters>800)break;
    if(errors.length||state?.error)throw Error(errors.join('\n')||state.error);
  }
  const stopped=await page.evaluate(()=>window.flytastic);assert.equal(stopped.nearDetail.mode,'view');assert.equal(stopped.nearDetail.radius,null);assert.equal(stopped.nearDetail.visible,true);assert.ok(stopped.nearDetail.houses>0&&stopped.nearDetail.trees>0);assert.ok(stopped.nearDetail.farthestVisibleMeters>800,'Visible scenery extends beyond the old radius');
  await page.screenshot({path:path.join(directory,'released.png')});
  const pad=await page.locator('#flight-pad').boundingBox();await page.mouse.move(pad.x+pad.width/2,pad.y+pad.height*.4);await page.mouse.down();
  await page.waitForFunction(()=>window.flytastic?.nearDetail?.mode==='flight');
  const held=await page.evaluate(()=>window.flytastic);assert.equal(held.nearDetail.radius,800);
  await page.waitForFunction(()=>window.flytastic.nearDetail.visible&&window.flytastic.nearDetail.houses>0&&window.flytastic.nearDetail.trees>0,null,{timeout:60000});
  assert.ok((await page.evaluate(()=>window.flytastic.nearDetail.farthestVisibleMeters))<=800,'Flight draws stay within the camera radius');
  await page.mouse.up();await page.waitForFunction(()=>window.flytastic?.nearDetail?.mode==='view'&&window.flytastic.nearDetail.visible,null,{timeout:60000});
  const released=await page.evaluate(()=>window.flytastic);assert.equal(released.nearDetail.radius,null);assert.equal(released.error,'');assert.equal(released.glError,0);
  await page.keyboard.down('w');await page.waitForFunction(()=>window.flytastic.nearDetail.mode==='flight');await page.keyboard.up('w');await page.waitForFunction(()=>window.flytastic.nearDetail.mode==='view');
  await page.click('#view-menu');
  await page.locator('#flight-radius').evaluate(el=>{el.value='1600';el.dispatchEvent(new Event('input'));el.dispatchEvent(new Event('change'));});
  assert.equal(await page.locator('#flight-radius-value').textContent(),'1600 m');assert.equal(new URL(page.url()).searchParams.get('detailRadius'),'1600');
  await page.click('#view-menu');await page.locator('#flight-pad').focus();await page.keyboard.down('w');await page.waitForFunction(()=>window.flytastic.nearDetail.radius===1600);
  assert.ok((await page.evaluate(()=>window.flytastic.nearDetail.farthestVisibleMeters))<=1600);await page.keyboard.up('w');await page.waitForFunction(()=>window.flytastic.nearDetail.radius===null);
  await page.keyboard.press('Escape');
  await page.click('#view-menu');await page.locator('#near-detail').uncheck();await page.waitForFunction(()=>window.flytastic.nearDetail.enabled===false);await page.locator('#near-detail').check();await page.click('#view-menu');
  await page.waitForFunction(()=>window.flytastic.nearDetail.mode==='view'&&window.flytastic.nearDetail.visible&&window.flytastic.nearDetail.houses>0,null,{timeout:60000});
  const saved=await page.evaluate(async()=>{
    let source;
    for(let attempt=0;attempt<20&&!source;attempt++){
      for(let y=350;y<850&&!source;y+=60)for(let x=350;x<1100&&!source;x+=60)source=window.streamingTest.pick(x,y);
      if(!source)await new Promise(resolve=>setTimeout(resolve,300));
    }
    if(!source)throw Error('No streamed building could be picked');
    const {extractBuilding}=await import('/house-building.js'),{prepareHouse,faceColorKey}=await import('/house-geometry.js'),{sourceKey}=await import('/house-source.js');
    const extracted=await extractBuilding(source),house=prepareHouse(extracted.triangles,undefined,{pack:false});
    const id=[...new Uint8Array(await crypto.subtle.digest('SHA-256',new TextEncoder().encode(sourceKey(extracted.source))))].map(v=>v.toString(16).padStart(2,'0')).join('');
    const colors=Object.fromEntries(house.faces.map(f=>[faceColorKey(house,f),'#bb4488']));
    const response=await fetch('/api/house-textures/'+id+'/save',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({source:extracted.source,colors,baseRevision:0})});
    if(!response.ok)throw Error(JSON.stringify(await response.json()));return {id,faces:house.faces.length};
  });
  await page.reload();
  await page.waitForFunction(()=>{
    const detail=window.flytastic?.nearDetail;
    return detail?.error||(detail?.mode==='view'&&detail.visible&&detail.houses>0&&detail.trees>0&&detail.customHouses>0);
  },null,{timeout:90000});
  assert.equal(await page.evaluate(()=>window.flytastic.nearDetail.error),'','Scenery loads after reload');
  assert.equal(await page.locator('#flight-radius').inputValue(),'1600','Flight radius survives reload');
  console.log('Saved face colors attach to streamed building:',JSON.stringify(saved));
  await page.goto(base+'/?model=swisstopo&detail=1&detailSurface=1&flattened=0'+cameraHash(pose));
  await page.waitForFunction(()=>window.flytastic?.nearDetail?.visible&&window.flytastic.nearDetail.houses>0,null,{timeout:90000});
  assert.equal(await page.evaluate(()=>window.flytastic.effectiveFlattened),true,'View mode bypasses the local complete-cell terrain gate');
  const secondPad=await page.locator('#flight-pad').boundingBox();await page.mouse.move(secondPad.x+secondPad.width/2,secondPad.y+secondPad.height*.85);await page.mouse.down();
  await page.waitForFunction(()=>window.flytastic.nearDetail.mode==='flight');assert.equal(await page.evaluate(()=>window.flytastic.effectiveFlattened),false,'Flight restores the requested raised-terrain mode');
  await page.mouse.up();await page.waitForFunction(()=>window.flytastic.nearDetail.mode==='view'&&window.flytastic.effectiveFlattened);
  assert.deepEqual(errors,[]);assert.deepEqual(consoleErrors,[]);await writeFile(path.join(directory,'report.json'),JSON.stringify({stopped:stopped.nearDetail,held:held.nearDetail,released:released.nearDetail,errors},null,2));
  console.log('View streaming checks passed: distant scenery, pointer/keyboard release, bounded flight and cleanup.');
}catch(e){console.error(logs);throw e;}finally{await browser?.close();server?.kill();}
