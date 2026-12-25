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
  const page=await browser.newPage({viewport:{width:1200,height:800}}),errors=[],failedTiles=[];
  page.on('pageerror',error=>errors.push(error.message));
  page.on('response',response=>{if(response.url().includes('/overlays/routes/')&&!response.ok())failedTiles.push(response.url());});
  const results=[];
  for(const [name,longitude,latitude,height,layers] of [
    ['zurich',8.54,47.37,1700,'primary,cycle'],
    ['geneva',6.14,46.20,1700,'primary,trails'],
    ['zermatt',7.75,46.02,4300,'pistes'],
  ]){
    const pose=cameraFromGeographic({longitude,latitude,height,heading:0,pitch:-1.1});
    await page.goto(base+'/?model=swisstopo&detail=0&villages=0&peaks=0&osm='+layers+cameraHash(pose));
    await page.waitForFunction(()=>window.flytastic?.ready&&window.flytastic.osm.count>0&&!window.flytastic.osm.loading,null,{timeout:120000});
    const state=await page.evaluate(()=>window.flytastic);
    assert.equal(state.error,'');assert.equal(state.osm.error,'');assert.equal(state.glError,0);
    results.push({name,...state.osm});
    await page.screenshot({path:dir+'/'+name+'.png'});
    await page.click('#view-menu');
    assert.equal(await page.locator('#about-panel').getAttribute('open'),null);
    assert.equal(await page.isVisible('#osm-trails'),true);
    assert.equal(await page.isEnabled('#cycle-routes'),true);
    assert.equal(await page.isEnabled('#ski-pistes'),true);
    if(name==='zurich'){
      await page.check('#transport-routes');await page.check('#osm-trails');
      await page.uncheck('#transport-routes');
      assert.equal(await page.isChecked('#cycle-routes'),true);assert.equal(await page.isChecked('#osm-trails'),true);
      await page.click('#about-panel > summary');assert.ok(await page.isVisible('#overlay-credits'));
      await page.setViewportSize({width:390,height:844});
      assert.ok(await page.locator('#view-options').evaluate(el=>el.scrollWidth<=el.clientWidth));
      await page.screenshot({path:dir+'/phone.png'});await page.setViewportSize({width:1200,height:800});
    }
    if(name==='zermatt'){
      assert.equal(await page.isChecked('#winter'),false,'Pistes work without winter appearance');
      await page.uncheck('#ski-pistes');
      await page.waitForFunction(()=>!window.flytastic.osm.count&&!window.flytastic.osm.loading);
    }
  }
  assert.deepEqual(failedTiles,[]);assert.deepEqual(errors,[]);
  console.log(JSON.stringify(results,null,2));
}catch(error){throw error;}
finally{await browser?.close();server.kill();}
