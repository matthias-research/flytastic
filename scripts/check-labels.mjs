import assert from 'node:assert/strict';
import {chromium} from 'playwright';
import {spawn} from 'node:child_process';
import {mkdir,writeFile} from 'node:fs/promises';
import {cameraFromGeographic,cameraHash} from '../public/camera-state.js';

const port='3031',base=`http://127.0.0.1:${port}`;
const server=spawn(process.execPath,['server.mjs'],{env:{...process.env,PORT:port},windowsHide:true,stdio:'pipe'});
let browser,logs='';const errors=[],report={};
server.stdout.on('data',b=>logs+=b);server.stderr.on('data',b=>logs+=b);
await mkdir('.local',{recursive:true});
try {
  for(let i=0;i<100;i++){try{if((await fetch(`${base}/api/models`)).ok)break;}catch{}await new Promise(r=>setTimeout(r,100));}
  const models=await fetch(`${base}/api/models`).then(r=>r.json());
  browser=await chromium.launch({channel:'msedge',headless:true});
  const page=await browser.newPage({viewport:{width:1440,height:1000}});
  page.on('pageerror',e=>errors.push(e.message));
  for(const model of models.filter(m=>m.available)) {
    await page.goto(`${base}/?model=${model.id}`);
    await page.waitForFunction(()=>window.flytastic?.ready||window.flytastic?.error,null,{timeout:120000});
    assert.equal(await page.evaluate(()=>window.flytastic.error),'');
    await page.waitForFunction(()=>window.flytastic?.labels?.flags==='ready'&&window.flytastic?.labels?.peaks==='ready',null,{timeout:30000});
    await page.waitForFunction(()=>window.flytastic.labels.shown>0,null,{timeout:60000});
    report[model.id]=await page.evaluate(()=>window.flytastic.labels);
    await page.screenshot({path:`.local/labels-${model.id}.png`});
    const pose=await page.evaluate(()=>window.flytasticSession.camera());
    if(await page.locator('#view-options').isHidden())await page.click('#view-menu');
    await page.locator('#village-names').uncheck();await page.locator('#mountain-peaks').uncheck();
    await page.waitForFunction(()=>window.flytastic.labels.shown===0);
    assert.deepEqual(await page.evaluate(()=>window.flytasticSession.camera()),pose,'Layer toggles preserve camera');
    assert.equal(await page.locator('#overlay-credits').isVisible(),false);
    await page.reload();
    await page.waitForFunction(()=>window.flytastic?.ready,null,{timeout:120000});
    assert.equal(await page.locator('#village-names').isChecked(),false);assert.equal(await page.locator('#mountain-peaks').isChecked(),false);
    if(await page.locator('#view-options').isHidden())await page.click('#view-menu');
    await page.locator('#mountain-peaks').check();
    await page.waitForFunction(()=>window.flytastic.labels.shown>0,null,{timeout:60000});
    await page.screenshot({path:`.local/peaks-${model.id}.png`});
    await page.locator('#village-names').check();await page.locator('#mountain-peaks').uncheck();
    await page.waitForFunction(()=>window.flytastic.labels.shown>0,null,{timeout:60000});
    await page.screenshot({path:`.local/villages-${model.id}.png`});
    // Missing optional data must leave flight and the other layer available.
    await page.route('**/overlays/peaks.json',route=>route.fulfill({status:503,body:'unavailable'}));
    await page.reload();
    await page.waitForFunction(()=>window.flytastic?.ready&&window.flytastic?.labels?.peaks==='error',null,{timeout:120000});
    assert.equal(await page.evaluate(()=>window.flytastic.error),'');
    assert.equal(await page.locator('#mountain-peaks').isDisabled(),true);
    await page.unroute('**/overlays/peaks.json');
  }
  // Looking south in Zürich, the same two labels fall on a wall or over
  // the river. Check rendered pixels since both views reserve layout slots.
  await page.setViewportSize({width:1280,height:850});
  for(const [name,longitude,latitude] of [['wall',8.541812,47.371356],['river',8.54208,47.37127]]){
    const pose=cameraFromGeographic({longitude,latitude,height:450,heading:3.34,pitch:0});
    // The viewer reads the camera hash at startup only.
    await page.goto('about:blank');
    await page.goto(base+'/?model=swisstopo&detail=1'+cameraHash(pose));
    await page.waitForFunction(()=>window.flytastic?.ready);
    assert.equal(await page.evaluate(()=>window.flytastic.eye[0]),pose.eye[0]);
    await page.check('#walk-mode');
    await page.locator('#flight-height-pad').press('Home'); // Keep the 2 m reference view.
    await page.waitForFunction(()=>!window.flytastic.walkWaiting&&window.flytastic.clearance<.0022&&window.flytastic.nearDetail.houses>5&&
      window.flytastic.labels.shown>=3&&window.flytastic.labels.flags==='ready',null,{timeout:60000});
    await page.waitForTimeout(2500);
    const png=await page.screenshot({path:'.local/labels-walk-'+name+'.png'});
    const counts=await page.evaluate(async data=>{
      const image=new Image();image.src='data:image/png;base64,'+data;await image.decode();
      const canvas=document.createElement('canvas');canvas.width=image.width;canvas.height=image.height;
      const ctx=canvas.getContext('2d');ctx.drawImage(image,0,0);
      function bright(x,y,w,h){
        const pixels=ctx.getImageData(x,y,w,h).data;
        let count=0;
        for(let i=0;i<pixels.length;i+=4)if(pixels[i]>210&&pixels[i+1]>210&&pixels[i+2]>160)count++;
        return count;
      }
      return {thalwil:bright(308,400,62,20),kilchberg:bright(410,360,76,54),entlisberg:bright(665,380,145,24)};
    },png.toString('base64'));
    if(name==='wall'){
      assert.equal(counts.kilchberg+counts.thalwil,0,'The building covers both village labels and flags');
      assert.equal(counts.entlisberg,0,'The building also covers the Entlisberg peak and elevation');
      // Confirm the same peak was selected, and returns when the wall is gone.
      await page.click('#view-menu');await page.uncheck('#near-detail');await page.click('#view-menu');
      await page.waitForFunction(()=>{
        const ctx=document.querySelector('#geographic-labels').getContext('2d');
        const pixels=ctx.getImageData(665,380,145,24).data;
        let ink=0;
        for(let i=0;i<pixels.length;i+=4)if(pixels[i]>210&&pixels[i+1]>210&&pixels[i+3]>180)ink++;
        return ink>30;
      },null,{timeout:10000});
    }else assert.ok(counts.thalwil>20,'The unobstructed village name is visible');
    assert.equal(await page.evaluate(()=>window.flytastic.glError),0);
  }
  assert.deepEqual(errors,[]);
  await writeFile('.local/labels-report.json',JSON.stringify(report,null,2));
  console.log(JSON.stringify(report,null,2));
} catch(error){console.error(logs);throw error;}
finally{await browser?.close();server.kill();}
