import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {chromium} from 'playwright';
import {cameraFromGeographic,cameraHash} from '../public/camera-state.js';

const port=process.env.TEST_PORT||'3058',base='http://127.0.0.1:'+port;
const server=spawn(process.execPath,['server.mjs'],{env:{...process.env,PORT:port},windowsHide:true,stdio:'inherit'});
const pose=cameraHash(cameraFromGeographic({longitude:8.723,latitude:47.24,height:550,heading:0,pitch:-.85}));
let browser;
try{
  for(let i=0;i<80;i++){
    try{if((await fetch(base+'/api/models')).ok)break;}catch{}
    await new Promise(resolve=>setTimeout(resolve,100));
  }
  browser=await chromium.launch({channel:'chrome',headless:true});
  for(const mobile of [false,true]){
    const viewport=mobile?{width:390,height:844}:{width:840,height:580};
    const page=await browser.newPage({viewport,deviceScaleFactor:3,isMobile:mobile,hasTouch:mobile});
    const errors=[];
    page.on('pageerror',e=>errors.push(e.message));
    await page.addInitScript(()=>{
      const clear=CanvasRenderingContext2D.prototype.clearRect;
      window.overlayDraws=0;
      CanvasRenderingContext2D.prototype.clearRect=function(...args){
        if(this.canvas.id==='geographic-labels')window.overlayDraws++;
        return clear.apply(this,args);
      };
    });
    const wait=fn=>page.waitForFunction(fn,null,{timeout:90000});
    const stats=()=>page.evaluate(()=>({
      frames:window.flytasticMetrics.snapshot().frames,draws:window.overlayDraws,
      ...window.flytasticSession.diagnostics(),
    }));
    const settings=()=>page.locator('#rendering input').evaluateAll(inputs=>inputs.map(i=>i.checked));
    const idle=()=>wait(()=>window.flytasticSession.diagnostics().sleeping);
    const url=base+'/?model=swisstopo&detail=0'+pose;
    await page.goto(url);
    await wait(()=>window.flytastic?.ready&&window.flytastic.labels.flags==='ready'&&window.flytastic.loading===0);
    if(mobile)await idle();
    await page.waitForTimeout(1200);
    const first=await stats();
    assert.deepEqual(await settings(),[mobile,mobile,!mobile,!mobile]);
    assert.equal(await page.locator('#ambient-occlusion').count(),1);
    assert.equal(first.width,viewport.width*(mobile?1:2));
    assert.equal(first.height,viewport.height*(mobile?1:2));
    assert.equal(first.msaaSamples,mobile?1:4);
    assert.equal(await page.evaluate(()=>window.flytastic.ambientOcclusion.enabled),!mobile);
    await page.waitForTimeout(1100);
    const after=await stats();
    assert.equal(after.frames===first.frames,mobile,'Only the on-demand view should stop drawing');
    assert.equal(after.draws,first.draws,'An unchanged view should reuse its overlay');
    await page.click('#view-menu');await page.click('#debug-panel > summary');
    await page.locator('#reduced-resolution').setChecked(!mobile);
    await page.waitForFunction(width=>window.flytasticSession.diagnostics().width===width,viewport.width*(mobile?2:1));
    assert.equal(new URL(page.url()).searchParams.has('ao'),false);
    await page.locator('#ambient-occlusion').setChecked(mobile);
    await page.waitForFunction(enabled=>window.flytastic.ambientOcclusion.enabled===enabled,mobile);
    await page.locator('#antialiasing').setChecked(mobile);
    await page.locator('#render-on-demand').setChecked(!mobile);
    await page.click('#view-menu');
    if(!mobile)await idle();
    const changed=await stats();
    assert.equal(changed.msaaSamples,mobile?4:1);
    assert.equal(changed.renderOnDemand,!mobile);
    assert.deepEqual(changed.camera,first.camera);
    assert.equal(await page.evaluate(()=>window.flytastic.glError),0);
    await page.reload();await wait(()=>window.flytastic?.ready);
    assert.deepEqual(await settings(),[!mobile,!mobile,mobile,mobile]);
    if(!mobile)await idle();
    else{
      await page.goto(base+'/?model=swisstopo&houseNumbers=1&osm=primary,cycle'+pose);
      await wait(()=>window.flytastic?.labels?.houseNumbers?.labels.length>=5&&!window.flytastic.labels.houseNumbers.pending&&
        window.flytastic.osm.count>0&&!window.flytastic.osm.loading&&!window.flytastic.nearDetail.preparing);
      await idle();
      const settled=await stats();
      await page.waitForTimeout(1200);
      assert.equal((await stats()).frames,settled.frames,'Settled addresses and routes must let the map sleep');
      assert.ok(settled.nearDetail.houses>0&&settled.nearDetail.trees>0);
    }
    const eye=await page.evaluate(()=>window.flytastic.eye);
    await page.mouse.move(viewport.width/2,viewport.height/2);
    await page.mouse.wheel(0,100);
    await page.waitForFunction(height=>window.flytastic.eye[1]!==height,eye[1]);
    await page.keyboard.press('Space');
    await wait(()=>window.flytastic.flightActive&&window.flytastic.speed>0);
    await page.keyboard.press('Escape');
    await wait(()=>!window.flytastic.flightActive);
    await idle();
    assert.equal(await page.evaluate(()=>window.flytastic.error),'');
    assert.equal(await page.evaluate(()=>window.flytastic.glError),0);
    assert.deepEqual(errors,[]);
    console.log(mobile?'Mobile':'Desktop','defaults, idle work, controls, reload, zoom and flight passed.');
    await page.close();
  }
  const models=await (await fetch(base+'/api/models')).json();
  if(models.some(m=>m.id==='original'&&m.available)){
    const page=await browser.newPage({viewport:{width:800,height:600}});
    await page.goto(base+'/?model=original&renderOnDemand=1');
    await page.waitForFunction(()=>window.flytastic?.ready&&window.flytasticSession.diagnostics().sleeping,null,{timeout:90000});
    const before=await page.evaluate(()=>window.flytasticSession.camera());
    await page.click('#view-menu');await page.click('#debug-panel > summary');
    await page.check('#reduced-resolution');
    await page.waitForFunction(()=>document.querySelector('#scene').width===600);
    await page.uncheck('#antialiasing');
    await page.waitForFunction(()=>window.flytastic?.ready&&window.flytastic.rendererId==='flytastic'&&
      !document.querySelector('#scene').getContext('webgl2').getContextAttributes().antialias,null,{timeout:60000});
    assert.deepEqual(await page.evaluate(()=>window.flytasticSession.camera()),before);
    assert.equal(await page.evaluate(()=>window.flytastic.glError),0);
    console.log('Original Flytastic idle, reduced resolution and antialiasing reload passed.');
  }
}finally{await browser?.close();server.kill();}
