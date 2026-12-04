import assert from 'node:assert/strict';
import {chromium} from 'playwright';
import {spawn} from 'node:child_process';
import {mkdir} from 'node:fs/promises';
import path from 'node:path';

const port='3054',base=`http://127.0.0.1:${port}`,directory=path.resolve('.local/house-photos-browser-'+Date.now());
await mkdir(directory,{recursive:true});
const server=spawn(process.execPath,['server.mjs'],{env:{...process.env,PORT:port,FLYTASTIC_TEXTURES:directory,FLYTASTIC_OWNER_KEY:'photo-browser-test'},windowsHide:true,stdio:'pipe'});
let browser,logs='';server.stdout.on('data',s=>logs+=s);server.stderr.on('data',s=>logs+=s);
try {
  for(let i=0;i<100;i++){try{if((await fetch(base+'/api/models')).ok)break;}catch{}await new Promise(r=>setTimeout(r,100));}
  browser=await chromium.launch({channel:process.env.FLYTASTIC_TEST_BROWSER||'msedge',headless:true});
  const context=await browser.newContext({viewport:{width:390,height:844},isMobile:true,hasTouch:true}),page=await context.newPage(),errors=[];
  page.on('pageerror',e=>errors.push(e.message));
  await context.route(base+'/photo-test',r=>r.fulfill({contentType:'text/html',body:`<!doctype html><meta name="viewport" content="width=device-width,initial-scale=1"><link rel="stylesheet" href="/house-photos.css"><button id="add">Add</button><button id="camera">Camera</button><button id="open">Photos</button><span id="count"></span><script type="module">
    import {createHousePhotos} from '/house-photos.js';
    window.source={tile:{url:'https://3d.geo.admin.ch/ch.swisstopo.swissbuildings3d.3d/v1/20260520/demo.b3dm',frame:[1,0,0,0,0,1,0,0,0,0,1,0,0,0,0,1],upAxis:'Z'},part:0,feature:0};
    const photos=createHousePhotos({getSource:()=>source,onCount:(s,n)=>document.querySelector('#count').textContent=n});
    document.querySelector('#add').onclick=photos.add;document.querySelector('#camera').onclick=photos.capture;document.querySelector('#open').onclick=photos.open;
  </script>`}));
  await page.goto(base+'/photo-test');
  const png=await page.evaluate(()=>{const c=document.createElement('canvas');c.width=600;c.height=400;c.getContext('2d').fillRect(0,0,600,400);return c.toDataURL().split(',')[1];});
  const file={name:'facade.png',mimeType:'image/png',buffer:Buffer.from(png,'base64')};
  const chooserPromise=page.waitForEvent('filechooser');await page.locator('#add').click();const chooser=await chooserPromise;
  assert.equal(chooser.isMultiple(),true);await chooser.setFiles([file,{...file,name:'roof.png'}]);
  await page.waitForFunction(()=>document.querySelector('#count').textContent==='2');
  assert.equal(await page.locator('.house-photo').count(),2);
  assert.equal(await page.locator('.house-photo img').first().evaluate(img=>img.complete&&img.naturalWidth>0),true);
  await page.screenshot({path:path.join(directory,'phone-gallery.png')});
  await page.getByRole('button',{name:'Hausfotos schliessen'}).click();
  const cameraPromise=page.waitForEvent('filechooser');await page.locator('#camera').click();const camera=await cameraPromise;
  assert.equal(await camera.element().getAttribute('capture'),'environment');await camera.setFiles(file);
  await page.waitForFunction(()=>document.querySelector('#count').textContent==='3');
  await page.getByRole('button',{name:'Hausfotos schliessen'}).click();
  // A different browser session can use phone uploads with no account.
  const desktop=await browser.newContext({viewport:{width:1280,height:900}}),editor=await desktop.newPage();editor.on('pageerror',e=>errors.push(e.message));
  await editor.goto(base+'/house-editor.html?demo=1');
  await editor.waitForFunction(()=>window.houseWorkshop?.state.views.modelReady,null,{timeout:60000});
  await editor.locator('#house-photos').click();assert.equal(await editor.locator('.house-photo').count(),3);
  await editor.locator('.house-photo-select').first().click();await editor.waitForFunction(()=>!document.querySelector('#set').disabled);
  await editor.locator('#set').click();await editor.waitForFunction(()=>window.houseWorkshop.state.stagedFaces.length>0);
  const staged=await editor.evaluate(()=>window.houseWorkshop.state.workingTexture);
  await editor.locator('#house-photos').click();await editor.locator('.house-photo-select').nth(1).click();
  await editor.waitForFunction(()=>!document.querySelector('#set').disabled);
  assert.equal(await editor.evaluate(()=>window.houseWorkshop.state.workingTexture),staged,'Choosing another server photo preserves staged texture');
  await editor.locator('#house-photos').click();
  editor.once('dialog',d=>d.dismiss());await editor.getByRole('button',{name:'Löschen',exact:true}).first().click();assert.equal(await editor.locator('.house-photo').count(),3);
  editor.once('dialog',d=>d.accept());await editor.getByRole('button',{name:'Löschen',exact:true}).first().click();await editor.waitForFunction(()=>document.querySelectorAll('.house-photo').length===2);
  assert.equal(await editor.evaluate(()=>window.houseWorkshop.state.workingTexture),staged,'Deleting a source photo preserves staged texture');
  await editor.screenshot({path:path.join(directory,'desktop-gallery.png')});
  assert.deepEqual(errors,[]);console.log('House photo browser checks passed: multiple uploads, phone camera input, cross-session editor selection, staged work preservation, deletion confirmation. Artifacts: '+directory);
}catch(e){console.error(logs);throw e;}finally{await browser?.close();server.kill();}
