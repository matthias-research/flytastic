import assert from 'node:assert/strict';
import {chromium} from 'playwright';
import {spawn} from 'node:child_process';
import {mkdir} from 'node:fs/promises';
import path from 'node:path';

const port=process.env.TEST_PORT||'3058',base=`http://127.0.0.1:${port}`,directory=path.resolve('.local/house-appearance-browser-'+Date.now());
await mkdir(directory,{recursive:true});let server,browser,logs='';
try{
  server=spawn(process.execPath,['server.mjs'],{env:{...process.env,PORT:port,FLYTASTIC_TEXTURES:directory},windowsHide:true,stdio:['ignore','pipe','pipe']});
  server.stdout.on('data',b=>logs+=b);server.stderr.on('data',b=>logs+=b);
  for(let i=0;i<80;i++){try{if((await fetch(base+'/api/models')).ok)break;}catch{}await new Promise(resolve=>setTimeout(resolve,100));}
  browser=await chromium.launch({channel:process.env.FLYTASTIC_TEST_BROWSER||'chrome',headless:true,args:['--use-fake-device-for-media-stream']});
  const page=await browser.newPage({viewport:{width:1400,height:950}}),errors=[],writes=[],preparations=[];
  page.on('pageerror',e=>errors.push(e.message));page.on('request',r=>{if(r.url().endsWith('/save'))writes.push(r.postDataJSON());if(r.url().endsWith('/prepare'))preparations.push(r.url());});
  const ready=()=>page.waitForFunction(()=>window.houseWorkshop?.state.views.modelReady&&!document.getElementById('parameters').disabled,null,{timeout:60000});
  const returnPath='/?model=swisstopo&detail=1&testReturn=1#previous-camera';
  await page.addInitScript(path=>sessionStorage.setItem('flytastic:return',path),returnPath);
  await page.route(base+returnPath.split('#')[0],route=>route.fulfill({contentType:'text/html',body:'<title>Viewer</title>'}));
  const exitEditor=async label=>{
    await page.getByRole('button',{name:label,exact:true}).click();
    await page.waitForURL(base+returnPath);
  };
  const color=async(id,value)=>page.locator('#'+id).evaluate((input,v)=>{input.value=v;input.dispatchEvent(new Event('input',{bubbles:true}));},value);
  await page.addInitScript(()=>{
    if(location.search.includes('noPicker')){delete window.EyeDropper;return;}
    window.EyeDropper=class {
      async open(){
        window.pickedWithActivation=navigator.userActivation.isActive;
        if(!window.sampleColor)throw new DOMException('Cancelled','AbortError');
        return {sRGBHex:window.sampleColor};
      }
    };
  });
  await page.goto(base+'/house-editor.html?demo=1');await ready();
  assert.equal(await page.locator('.camera-button').count(),0,'Desktop keeps the existing color controls');
  assert.equal(await page.locator('#windows').isChecked(),true,'Windows are enabled by default');
  assert.equal(await page.locator('input[type=file],#alignment,#select-all,#set').count(),0);
  assert.equal(await page.evaluate(()=>Boolean(window.houseWorkshop.state.house.uvs)),false);
  const orbitState=()=>page.evaluate(()=>{
    const C=Cesium,{viewer,state:{house}}=window.houseWorkshop,camera=viewer.camera;
    const center=C.BoundingSphere.fromPoints(house.mesh.flatMap(t=>t.points.map(p=>new C.Cartesian3(...p.map((v,i)=>v+house.origin[i]))))).center;
    const toCenter=C.Cartesian3.subtract(center,camera.positionWC,new C.Cartesian3());
    return {position:[camera.positionWC.x,camera.positionWC.y,camera.positionWC.z],distance:C.Cartesian3.magnitude(toCenter),alignment:C.Cartesian3.dot(C.Cartesian3.normalize(toCenter,new C.Cartesian3()),camera.directionWC)};
  });
  const viewBox=await page.locator('#building-view').boundingBox();
  for(const [x,y,modifier] of [[0.85,0.25,null],[0.5,0.5,null],[0.7,0.7,'Shift']]){
    const before=await orbitState();if(modifier)await page.keyboard.down(modifier);
    await page.mouse.move(viewBox.x+viewBox.width*x,viewBox.y+viewBox.height*y);await page.mouse.down();
    await page.mouse.move(viewBox.x+viewBox.width*x-100,viewBox.y+viewBox.height*y+45,{steps:12});await page.mouse.up();
    if(modifier)await page.keyboard.up(modifier);await page.waitForTimeout(200);
    const after=await orbitState();
    assert.ok(Math.hypot(...after.position.map((v,i)=>v-before.position[i]))>0.1,'Dragging rotates from both the house and empty background');
    assert.ok(Math.abs(after.distance-before.distance)<0.001,'Orbit keeps a constant distance from the house center');
    assert.ok(after.alignment>0.999999,'House center remains the rotation target');
  }
  const beforeZoom=await orbitState();await page.mouse.wheel(0,-200);await page.waitForTimeout(400);
  const afterZoom=await orbitState();assert.ok(afterZoom.distance<beforeZoom.distance);assert.ok(afterZoom.alignment>0.999999,'Zoom retains the same house-centered target');
  await page.click('#reset-view');
  await page.screenshot({path:path.join(directory,'automatic.png')});
  const defaultImage=await page.locator('#building-view').screenshot();
  const gridBefore=await page.evaluate(()=>Array.from(window.houseWorkshop.state.house.facade.pixels));
  assert.equal(await page.locator('#eyedropper-help').isVisible(),false);
  await page.click('#roof-eyedropper');
  assert.equal(await page.evaluate(()=>window.houseWorkshop.state.dirty),false,'Cancelling leaves the house unchanged');
  assert.equal(await page.locator('#status').getAttribute('data-error'),'false');
  await page.evaluate(()=>window.sampleColor='#993322');
  await page.click('#roof-eyedropper');
  assert.equal(await page.evaluate(()=>window.pickedWithActivation),true);
  assert.deepEqual(await page.evaluate(()=>window.houseWorkshop.state.appearance),{roofColor:'#993322'});
  await page.evaluate(()=>window.sampleColor='#E8DBA3');
  await page.locator('#wall-eyedropper').press('Enter');
  assert.equal(await page.inputValue('#wall-color'),'#e8dba3');
  assert.equal(await page.inputValue('#roof-color'),'#993322');
  assert.deepEqual(await page.locator('.parameter input[type=color]').evaluateAll(inputs=>inputs.map(i=>i.id)),['roof-color','wall-color','shutter-color']);
  assert.ok(await page.locator('#shutter-eyedropper').isDisabled());
  await page.locator('#window-width').fill('65');await page.locator('#shutters').check();
  await page.evaluate(()=>window.sampleColor='#2255BB');
  await page.click('#shutter-eyedropper');
  assert.equal(await page.inputValue('#shutter-color'),'#2255bb');
  assert.equal(writes.length,0,'Sampling only changes the preview until saved');
  await page.waitForTimeout(350);assert.notDeepEqual(await page.locator('#building-view').screenshot(),defaultImage);
  const expected={roofColor:'#993322',wallColor:'#e8dba3',windowWidthRatio:0.65,shutters:true,shutterColor:'#2255bb'};
  assert.deepEqual(await page.evaluate(()=>window.houseWorkshop.state.appearance),expected);
  assert.deepEqual(await page.evaluate(()=>Array.from(window.houseWorkshop.state.house.facade.pixels)),gridBefore,'Width changes preserve window rows and columns');
  await page.locator('#window-height').fill('60');expected.windowHeightRatio=0.6;
  assert.deepEqual(await page.evaluate(()=>Array.from(window.houseWorkshop.state.house.facade.pixels)),gridBefore,'Height changes preserve fixed rows and columns');
  await page.locator('#window-spacing').fill('4');expected.windowSpacing=4;
  await page.locator('#windows').uncheck();expected.windows=false;
  const id=await page.evaluate(()=>window.houseWorkshop.state.id);
  const reopen=async()=>{await page.goto(base+'/house-editor.html?id='+id);await ready();};
  await exitEditor('OK');
  assert.deepEqual(writes[0].appearance,expected);assert.deepEqual(Object.keys(writes[0]).sort(),['source','baseRevision','appearance'].sort());assert.equal(preparations.length,0);
  await reopen();assert.deepEqual(await page.evaluate(()=>window.houseWorkshop.state.appearance),expected);
  assert.equal(await page.locator('#windows').isChecked(),false,'Window visibility survives reload');
  assert.equal(await page.locator('#shutters').isDisabled(),true);
  assert.ok(await page.locator('#shutter-eyedropper').isDisabled());
  await page.locator('#windows').check();expected.windows=true;
  assert.ok(await page.locator('#shutter-eyedropper').isEnabled());
  await exitEditor('OK');await reopen();
  assert.deepEqual(await page.evaluate(()=>window.houseWorkshop.state.appearance),expected);
  await page.click('#reset-all');await exitEditor('Cancel');await reopen();
  assert.deepEqual(await page.evaluate(()=>window.houseWorkshop.state.appearance),expected,'Cancel restores the saved settings');
  await exitEditor('OK');await reopen();
  assert.equal(writes.length,2,'Cancel and OK without changes create no revisions');
  await page.screenshot({path:path.join(directory,'customized.png')});
  await page.locator('#window-spacing').fill('20');
  assert.equal(await page.locator('#window-spacing-value').textContent(),'Ein Fenster pro Wand');
  assert.equal(await page.evaluate(()=>window.houseWorkshop.state.appearance.windowSpacing),0);
  await page.locator('#window-width').fill('100');await page.locator('#shutters').uncheck();
  const windowRows=column=>page.evaluate(column=>new Promise(resolve=>{
    const {viewer}=window.houseWorkshop,scene=viewer.scene;
    const remove=scene.postRender.addEventListener(()=>{
      remove();const w=scene.drawingBufferWidth,h=scene.drawingBufferHeight;
      for(const x of column===undefined?[0.5,0.55,0.6,0.65].map(f=>Math.floor(w*f)):[column]){
        const pixels=scene.context.readPixels({x,y:0,width:1,height:h}),rows=[];
        for(let y=0;y<h;y++){
          const [r,g,b]=pixels.subarray(y*4,y*4+3);
          if(b>r+8&&g>r&&!(Math.abs(r-34)<=2&&Math.abs(g-59)<=2&&Math.abs(b-68)<=2))rows.push(h-1-y);
        }
        rows.sort((a,b)=>a-b);const bands=[];
        for(const row of rows){const last=bands.at(-1);if(last&&row-last.bottom<=2)last.bottom=row;else bands.push({top:row,bottom:row});}
        const windows=bands.filter(b=>b.bottom-b.top>=3);
        if(column!==undefined||windows.length===3){resolve({x,bands:windows});return;}
      }
      resolve({bands:[]});
    });scene.requestRender();
  }),column);
  await page.locator('#window-height').fill('20');await page.waitForTimeout(100);
  const short=await windowRows();assert.equal(short.bands.length,3,'Three storeys of short windows are visible');
  await page.locator('#windows').uncheck();await page.waitForTimeout(100);
  assert.equal((await windowRows(short.x)).bands.length,0,'Disabling windows removes all procedural window details');
  await page.locator('#windows').check();
  await page.screenshot({path:path.join(directory,'short-windows.png')});
  await page.locator('#window-height').fill('80');await page.waitForTimeout(100);
  const tall=await windowRows(short.x);assert.equal(tall.bands.length,3);
  short.bands.forEach((band,i)=>{
    assert.ok(Math.abs(tall.bands[i].top-band.top)<=2,'Window tops stay fixed when height changes');
    assert.ok(tall.bands[i].bottom>band.bottom+10,'Windows grow downward');
  });
  await page.screenshot({path:path.join(directory,'tall-windows.png')});
  await page.locator('#window-width').fill('65');await page.locator('#window-height').fill('60');await page.locator('#window-spacing').fill('4');await page.locator('#shutters').check();
  assert.equal(await page.evaluate(()=>window.houseWorkshop.state.dirty),false,'Restoring the saved width and height clears the dirty state');
  assert.equal(await page.locator('#review,#owner-access,#publish,#discard').count(),0);
  await page.click('#reset-all');await exitEditor('OK');await reopen();
  assert.equal(await page.locator('#windows').isChecked(),true,'Alles automatisch restores the default of showing windows');
  assert.deepEqual(await page.evaluate(()=>window.houseWorkshop.state.appearance),{});
  assert.equal(await page.locator('#wall-eyedropper').isEnabled(),true);
  await page.setViewportSize({width:390,height:844});await page.waitForTimeout(250);
  assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth>innerWidth),false);await page.screenshot({path:path.join(directory,'mobile.png'),fullPage:true});
  for(const surface of ['roof','wall','shutter']){
    const input=await page.locator('#'+surface+'-color').boundingBox(),button=await page.locator('#'+surface+'-eyedropper').boundingBox();
    assert.ok(button.x>=input.x+input.width&&button.y===input.y&&button.width>=44&&button.height>=44);
  }
  await page.goto(base+'/house-editor.html?demo=1&noPicker=1');await ready();
  assert.equal(await page.locator('#eyedropper-help').isVisible(),true);
  await page.locator('#shutters').check();
  for(const surface of ['roof','wall','shutter']){
    assert.equal(await page.locator('#'+surface+'-eyedropper').isDisabled(),true);
    assert.equal(await page.locator('#'+surface+'-color').isEnabled(),true);
  }
  await color('wall-color','#abcdef');
  assert.equal(await page.evaluate(()=>window.houseWorkshop.state.appearance.wallColor),'#abcdef');
  await page.route('**/save',route=>route.fulfill({status:409,json:{error:'Save conflict'}}),{times:1});
  await page.click('#save');await page.locator('#status[data-error=true]').waitFor();
  assert.equal(await page.inputValue('#wall-color'),'#abcdef','A failed save keeps the preview open');
  assert.equal(await page.locator('#save').isEnabled(),true);
  await exitEditor('Cancel');
  await reopen();assert.deepEqual(await page.evaluate(()=>window.houseWorkshop.state.appearance),{});
  assert.equal(await page.evaluate(()=>window.houseWorkshop.state.views.error),'');assert.deepEqual(errors,[]);
  await checkCamera();
  console.log('House editor checks passed for preview, save, reload, Cancel, mobile layout, eyedroppers and camera sampling. Screenshots in '+directory);
}catch(e){console.error(logs);throw e;}finally{await browser?.close();server?.kill();}

async function checkCamera(){
  const context=await browser.newContext({viewport:{width:390,height:844},isMobile:true,hasTouch:true,permissions:['camera']});
  const page=await context.newPage(),errors=[],posts=[];
  page.on('pageerror',e=>errors.push(e.message));
  page.on('request',r=>{if(r.method()==='POST')posts.push(r.url());});
  await page.addInitScript(()=>{delete window.EyeDropper;});
  await page.goto(base+'/house-editor.html?demo=1');
  await page.waitForFunction(()=>window.houseWorkshop?.state.views.modelReady);
  const dialog=page.locator('#color-camera'),capture=page.locator('#camera-capture');
  const open=async surface=>{
    await page.locator('#'+surface+'-camera').tap();
    await capture.waitFor({state:'visible',timeout:10000});
    assert.match(await page.locator('#camera-hex').textContent(),/^#[0-9A-F]{6}$/);
    await page.evaluate(()=>window.testCameraStream=document.querySelector('#color-camera video').srcObject);
  };
  const closed=async()=>{
    await dialog.waitFor({state:'hidden'});
    assert.equal(await page.evaluate(()=>window.testCameraStream.active),false);
  };
  assert.equal(await page.locator('.camera-button').count(),3);
  assert.ok(await page.locator('#wall-eyedropper').isDisabled());
  assert.ok(await page.locator('#shutter-camera').isDisabled());
  await page.screenshot({path:path.join(directory,'camera-buttons.png'),fullPage:true});
  await open('wall');
  await page.screenshot({path:path.join(directory,'camera-preview.png')});
  await page.setViewportSize({width:844,height:390});
  await page.waitForFunction(()=>document.getElementById('color-camera').clientWidth===844);
  assert.equal(await page.locator('#mobile-fullscreen[open]').count(),0);
  const target=await page.locator('#camera-target').boundingBox();
  assert.equal(target.x+target.width/2,422);
  assert.equal(target.y+target.height/2,195);
  await page.setViewportSize({width:390,height:844});
  await page.locator('#camera-cancel').tap();await closed();
  assert.equal(await page.evaluate(()=>window.houseWorkshop.state.dirty),false);
  await page.locator('#shutters').check();
  for(const surface of ['roof','wall','shutter']){
    await open(surface);
    await dialog.dispatchEvent('touchstart',{touches:[{identifier:1,clientX:120,clientY:300},{identifier:2,clientX:180,clientY:300}]});
    await dialog.dispatchEvent('touchmove',{touches:[{identifier:1,clientX:90,clientY:300},{identifier:2,clientX:210,clientY:300}]});
    assert.equal(await page.locator('#camera-zoom').textContent(),'2,0×');
    await capture.tap();await closed();
    const sampled=await page.evaluate(s=>window.houseWorkshop.state.appearance[s+'Color'],surface);
    assert.match(sampled,/^#[0-9a-f]{6}$/);
    assert.equal(await page.inputValue('#'+surface+'-color'),sampled);
  }
  const before=await page.evaluate(()=>window.houseWorkshop.state.appearance);
  await page.evaluate(()=>{
    navigator.mediaDevices.getUserMedia=async()=>{throw new DOMException('Denied','NotAllowedError');};
  });
  await page.locator('#wall-camera').tap();
  await page.getByText(/Kamerazugriff blockiert/).waitFor();
  await page.locator('#camera-cancel').tap();
  assert.deepEqual(await page.evaluate(()=>window.houseWorkshop.state.appearance),before);
  assert.deepEqual(posts,[],'Camera sampling never posts an image or settings');
  assert.deepEqual(errors,[]);
  await context.close();
}
