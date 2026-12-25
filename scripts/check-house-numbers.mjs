import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {mkdir,readFile} from 'node:fs/promises';
import {gunzipSync} from 'node:zlib';
import {chromium} from 'playwright';
import {cameraFromGeographic,cameraHash} from '../public/camera-state.js';
import {swissToWgs} from '../public/swiss-coordinates.js';

const port=process.env.TEST_PORT||'3056',base='http://127.0.0.1:'+port,dir='.local/house-numbers';
await mkdir(dir,{recursive:true});
const server=spawn(process.execPath,['server.mjs'],{env:{...process.env,PORT:port},windowsHide:true,stdio:['ignore','inherit','inherit']});
let browser;
try{
  for(let i=0;i<80;i++){
    try{if((await fetch(base+'/api/models')).ok)break;}catch{}
    await new Promise(resolve=>setTimeout(resolve,100));
  }
  browser=await chromium.launch({channel:'chrome',headless:true});
  const page=await browser.newPage({viewport:{width:1280,height:850}});
  const errors=[],requests=[];
  page.on('pageerror',e=>{errors.push(e.message);console.error(e.message);});
  page.on('console',m=>{if(['warning','error'].includes(m.type())&&!m.location().url.endsWith('/favicon.ico'))console.log(m.text().slice(0,300));});
  page.on('request',r=>{if(r.url().includes('/house-numbers/'))requests.push(r.url());});
  const wait=fn=>page.waitForFunction(fn,null,{timeout:60000});
  const shot=name=>page.screenshot({path:dir+'/'+name+'.png'});
  const pose=cameraFromGeographic({longitude:7.8556,latitude:46.685,height:695,heading:0,pitch:-.82});
  try{
    await page.goto(base+'/?model=swisstopo&detail=1'+cameraHash(pose));
    await wait(()=>window.flytastic?.nearDetail?.houses>0);
    assert.equal(requests.length,0);
    await page.click('#view-menu');await page.check('#house-numbers');await page.click('#view-menu');
    assert.equal(new URL(page.url()).searchParams.get('houseNumbers'),'1');
    await wait(()=>window.flytastic?.labels?.houseNumbers?.labels.length>=5);
    await page.waitForTimeout(3000);
    await shot('interlaken');
    const state=await page.evaluate(()=>window.flytastic);
    console.log(state.labels.houseNumbers.labels.length,'house numbers',requests);
    const addresses=JSON.parse(gunzipSync(await readFile('public/house-numbers/63-17.gz')));
    for(const {egid,number} of state.labels.houseNumbers.labels){
      const value=addresses[egid];
      assert.ok(value===number||Array.isArray(value)&&value.some(a=>a[0]===number));
    }
    assert.equal(state.glError,0);assert.equal(state.error,'');
    assert.equal(requests.length,new Set(requests).size);
    assert.equal(state.osm.count,0);
    await page.reload();await wait(()=>window.flytastic?.labels?.houseNumbers?.labels.length>0);
    assert.ok(await page.isChecked('#house-numbers'));
    await page.click('#view-menu');await page.uncheck('#near-detail');
    await wait(()=>!window.flytastic.labels.houseNumbers);
    assert.ok(await page.isDisabled('#house-numbers'));
    await page.check('#near-detail');await page.click('#view-menu');
    await wait(()=>window.flytastic?.labels?.houseNumbers?.labels.length>0);
    await page.click('#view-menu');await page.uncheck('#house-numbers');
    await wait(()=>!window.flytastic.labels.houseNumbers);
    assert.equal(new URL(page.url()).searchParams.has('houseNumbers'),false);
    await page.goto(base+'/?model=swisstopo&detail=1&houseNumbers=1&detailSurface=1&osm=primary,secondary,local'+cameraHash(pose));
    await wait(()=>window.flytastic?.labels?.houseNumbers?.labels.length>=5&&window.flytastic.labels.routes.length>0);
    await page.waitForTimeout(2500);
    await shot('streets');
    const combined=await page.evaluate(()=>window.flytastic.labels);
    console.log(combined.routes.length,'street names and',combined.houseNumbers.labels.length,'house numbers');
    assert.ok(combined.shown<=48);
    // The raised terrain flight layer streams its own building tiles.
    const pad=await page.locator('#flight-pad').boundingBox();
    await page.mouse.move(pad.x+pad.width/2,pad.y+pad.height/2);await page.mouse.down();
    await wait(()=>window.flytastic.nearDetail.mode==='flight'&&window.flytastic.labels.houseNumbers?.labels.length>0);
    assert.equal(await page.evaluate(()=>window.flytastic.error),'');
    await page.mouse.up();
    await wait(()=>window.flytastic.nearDetail.mode==='view'&&window.flytastic.labels.houseNumbers?.labels.length>0);
    const [longitude,latitude]=swissToWgs(631512,169948);
    const multi=cameraFromGeographic({longitude,latitude,height:665,heading:0,pitch:-1.29});
    await page.goto(base+'/?model=swisstopo&detail=1&houseNumbers=1'+cameraHash(multi));
    await wait(()=>window.flytastic?.labels?.houseNumbers?.labels.filter(l=>l.egid===190590471).length===5);
    const entrances=await page.evaluate(()=>window.flytastic.labels.houseNumbers.labels.filter(l=>l.egid===190590471));
    assert.deepEqual(entrances.sort((a,b)=>a.y-b.y).map(l=>l.number),['6a','6b','6c','6d','6e']);
    await page.waitForTimeout(1500);await shot('entrances');
    const high=cameraFromGeographic({longitude:7.8556,latitude:46.685,height:1040,heading:0,pitch:-1.4});
    await page.goto(base+'/?model=swisstopo&houseNumbers=1'+cameraHash(high));
    await wait(()=>window.flytastic?.nearDetail?.houses>0);
    await page.waitForTimeout(1000);
    assert.deepEqual(await page.evaluate(()=>window.flytastic.labels.houseNumbers.labels),[]);
    const staefa=cameraFromGeographic({longitude:8.723,latitude:47.24,height:550,heading:0,pitch:-.85});
    await page.goto(base+'/?model=swisstopo&detail=1&houseNumbers=1'+cameraHash(staefa));
    await wait(()=>window.flytastic?.labels?.houseNumbers?.labels.length>=5);
    const staefaLabels=await page.evaluate(()=>window.flytastic.labels.houseNumbers);
    assert.equal(staefaLabels.error,'');
    const staefaAddresses=JSON.parse(gunzipSync(await readFile('public/house-numbers/69-23.gz')));
    for(const {egid,number} of staefaLabels.labels)assert.ok(staefaAddresses[egid]?.some(entry=>entry[0]===number));
    assert.ok(requests.some(url=>url.endsWith('/69-23.gz')));
    console.log(staefaLabels.labels.length,'Stäfa house numbers on legacy buildings');
    await shot('staefa');
    await page.click('#view-menu');await page.uncheck('#house-numbers');
    await wait(()=>!window.flytastic.labels.houseNumbers);
    assert.deepEqual(errors,[]);
  }catch(e){
    console.log(requests,await page.evaluate(()=>window.flytastic));await shot('failure');throw e;
  }
}finally{await browser?.close();server.kill();}
