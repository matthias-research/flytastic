import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {mkdir} from 'node:fs/promises';
import {chromium} from 'playwright';
import {cameraFromGeographic,cameraHash} from '../public/camera-state.js';

const port=process.env.TEST_PORT||'3055',base='http://127.0.0.1:'+port,dir='.local/osm-check';
await mkdir(dir,{recursive:true});
const server=spawn(process.execPath,['server.mjs'],{env:{...process.env,PORT:port},windowsHide:true,stdio:['ignore','inherit','inherit']});
let browser;
try{
  for(let i=0;i<80;i++){
    try{if((await fetch(base+'/api/models')).ok)break;}catch{}
    await new Promise(resolve=>setTimeout(resolve,100));
  }
  browser=await chromium.launch({channel:'chrome',headless:true});
  const page=await browser.newPage({viewport:{width:1200,height:800}});
  const errors=[];let requests=0;
  page.on('pageerror',e=>{errors.push(e.message);console.error(e.message);});
  page.on('console',m=>{if(m.type()==='error'&&!m.location().url.endsWith('/favicon.ico'))console.log(m.location().url,m.text().slice(0,500));});
  page.on('request',r=>{if(r.url().endsWith('/overlays/interlaken.json'))requests++;});
  const wait=async predicate=>page.waitForFunction(predicate,null,{timeout:90000});
  const shot=name=>page.screenshot({path:dir+'/'+name+'.png'});
  try{
    await page.goto(base+'/?model=swisstopo&detail=0&peaks=0&villages=0');
    await wait(()=>window.flytastic?.ready);
    assert.equal(requests,0);
    await page.click('#view-menu');await page.click('#osm-panel summary');
    await page.click('#osm-visit');
    await wait(()=>window.flytastic?.ready&&window.flytastic.osm.count>3000&&!window.flytastic.osm.loading);
    await page.waitForFunction(()=>!window.flytastic.loading,null,{timeout:15000}).catch(()=>{});
    await page.waitForTimeout(1000);
    const state=await page.evaluate(()=>window.flytastic);
    console.log(state.osm,state.error,state.glError);
    assert.equal(state.osm.error,'');assert.equal(state.error,'');assert.equal(state.glError,0);
    assert.equal(requests,1);assert.ok(await page.isVisible('#overlay-credits'));
    const labels=state.labels.routes;
    assert.ok(labels.some(l=>l.layer==='tunnels')&&labels.some(l=>l.layer==='primary'));
    assert.equal(new Set(labels.map(l=>l.name)).size,labels.length);
    assert.ok(!labels.some(l=>l.layer==='local'),'Hide minor street labels at altitude');
    const overview=await shot('interlaken');
    const ink=await page.evaluate(async png=>{
      const image=new Image();image.src='data:image/png;base64,'+png;await image.decode();
      const canvas=document.createElement('canvas');canvas.width=image.width;canvas.height=image.height;
      const ctx=canvas.getContext('2d');ctx.drawImage(image,0,0);
      const pixels=ctx.getImageData(0,0,image.width,image.height).data;
      let red=0,orange=0;
      for(let i=0;i<pixels.length;i+=4){
        if(pixels[i]>195&&pixels[i+2]<115){
          if(pixels[i+1]<100)red++;
          else if(pixels[i+1]<165)orange++;
        }
      }
      return {red,orange};
    },overview.toString('base64'));
    assert.ok(ink.red>100&&ink.orange>100,'Visible trail and motorway colors on the terrain');
    await page.click('#view-menu');await page.uncheck('#osm-trails');
    await page.uncheck('#osm-street-names');
    await wait(()=>window.flytastic.labels.routes.length&&window.flytastic.labels.routes.every(l=>l.layer==='tunnels'));
    await page.uncheck('#osm-tunnel-names');
    await wait(()=>!window.flytastic.labels.routes.length);
    assert.equal(requests,1,'Toggling names reuses the line geometry');
    await page.fill('#osm-opacity','45');
    await wait(()=>window.flytastic.osm.opacity===.45);
    await shot('menu');
    assert.equal(new URL(page.url()).searchParams.get('osmOpacity'),'45');
    assert.ok(!new URL(page.url()).searchParams.get('osm').includes('trails'));
    assert.ok((await page.evaluate(()=>window.flytastic.osm.count))<state.osm.count);
    await page.reload();
    await wait(()=>window.flytastic?.ready&&window.flytastic.osm.count>1000&&!window.flytastic.osm.loading);
    assert.equal(await page.isChecked('#osm-trails'),false);
    assert.equal(await page.isChecked('#osm-street-names'),false);
    assert.equal(await page.isChecked('#osm-tunnel-names'),false);
    assert.equal(await page.evaluate(()=>window.flytastic.labels.routes.length),0);
    assert.equal(await page.inputValue('#osm-opacity'),'45');
    await page.click('#view-menu');await page.click('#osm-panel summary');
    await page.check('#osm-all');await page.uncheck('#osm-all');
    await wait(()=>!window.flytastic.osm.count&&!window.flytastic.osm.loading);
    assert.ok(!await page.isVisible('#overlay-credits'));
    const low=cameraFromGeographic({longitude:7.848,latitude:46.682,height:830,heading:1.35,pitch:-.21});
    await page.goto(base+'/?model=swisstopo&osm=all&detail=1'+cameraHash(low));
    await wait(()=>window.flytastic?.ready&&window.flytastic.osm.count>3000&&!window.flytastic.osm.loading);
    await wait(()=>window.flytastic.nearDetail?.readyTiles>0);
    await page.waitForTimeout(2500);
    await shot('low');
    assert.ok(await page.evaluate(()=>window.flytastic.labels.routes.some(l=>l.layer==='local')));
    await page.evaluate(()=>window.flytasticMetrics.reset());
    await page.keyboard.press('Space');
    await wait(()=>window.flytastic.flightActive);
    await page.waitForTimeout(3200);
    await shot('flight');
    console.log('Flight',await page.evaluate(()=>window.flytasticMetrics.snapshot()));
    assert.equal(await page.evaluate(()=>window.flytastic.glError),0);
    assert.equal(await page.evaluate(()=>window.flytastic.error),'');
    // Fly east along a long surface stretch of the A8 and the Rugen tunnel.
    // The point stays fixed early in flight. Its first change must be a
    // discrete jump along the route, with no intermediate animation frames.
    for(const [layer,name,longitude] of [['motorway','A8',7.855],['tunnels','Rugen',7.843]]){
      const pose=cameraFromGeographic({longitude,latitude:46.6719,height:1100,heading:Math.PI/2,pitch:-.83});
      pose.speed=360;
      await page.goto(base+'/?model=swisstopo&detail=0&peaks=0&villages=0&osm='+layer+cameraHash(pose));
      await page.waitForFunction(n=>window.flytastic?.labels?.routes?.some(l=>l.name===n),name);
      await page.waitForTimeout(1200);
      const before=await page.evaluate(n=>window.flytastic.labels.routes.find(l=>l.name===n),name);
      await page.keyboard.press('Space');
      await page.waitForTimeout(700);
      assert.deepEqual(await page.evaluate(n=>window.flytastic.labels.routes.find(l=>l.name===n),name),before);
      const moved=await page.waitForFunction(({name,longitude})=>window.flytastic.labels.routes.find(l=>l.name===name&&l.longitude!==longitude),
        before,{timeout:15000});
      const delta=(await moved.jsonValue()).longitude-before.longitude;
      assert.ok(delta>.00065,`${name} should jump at least 50 m on its first move`);
      await shot(layer);
    }
    await page.route('**/overlays/interlaken.json',r=>r.fulfill({status:200,contentType:'application/json',body:'{}'}));
    await page.goto(base+'/?model=swisstopo&detail=0&osm=all');
    await wait(()=>window.flytastic?.ready&&window.flytastic.osm.error);
    assert.equal(await page.evaluate(()=>window.flytastic.error),'');
    await page.unroute('**/overlays/interlaken.json');
    await page.click('#view-menu');await page.click('#osm-panel summary');
    await page.uncheck('#osm-all');await page.check('#osm-rail');
    await wait(()=>window.flytastic.osm.count>0&&!window.flytastic.osm.loading);
    assert.equal(await page.evaluate(()=>window.flytastic.osm.error),'');
    await page.setViewportSize({width:390,height:844});
    await page.check('#osm-trails');await page.click('#osm-visit');
    await wait(()=>window.flytastic.ready&&!window.flytastic.osm.loading);
    await page.click('#view-menu');
    await page.locator('#osm-visit').scrollIntoViewIfNeeded();
    assert.ok(await page.locator('#view-options').evaluate(el=>el.scrollWidth<=el.clientWidth));
    await shot('phone');
    const models=await page.evaluate(()=>fetch('/api/models').then(r=>r.json()));
    if(models.some(m=>m.id==='original'&&m.available)){
      const before=requests;
      await page.goto(base+'/?model=original&osm=all');
      await wait(()=>window.flytastic?.ready&&window.flytastic.labels?.villages==='ready');
      await page.click('#view-menu');
      assert.ok(!await page.isVisible('#osm-panel'));
      assert.ok(await page.isVisible('#overlay-credits'));
      assert.equal(requests,before);
    }
    assert.deepEqual(errors,[]);
  }catch(e){
    console.log(await page.evaluate(()=>window.flytastic));await shot('failure');throw e;
  }
}finally{await browser?.close();server.kill();}
