import assert from 'node:assert/strict';
import {chromium} from 'playwright';
import {spawn} from 'node:child_process';
import {mkdir} from 'node:fs/promises';
import path from 'node:path';

const port=process.env.TEST_PORT||'3048',base=`http://127.0.0.1:${port}`,directory=path.resolve('.local/house-colors-test-'+Date.now());
await mkdir(directory,{recursive:true});let browser,server,logs='';const errors=[];
try{
  server=spawn(process.execPath,['server.mjs'],{env:{...process.env,PORT:port,FLYTASTIC_TEXTURES:directory},windowsHide:true,stdio:['ignore','pipe','pipe']});
  server.stdout.on('data',b=>logs+=b);server.stderr.on('data',b=>logs+=b);
  for(let i=0;i<80;i++){try{if((await fetch(base+'/api/models')).ok)break;}catch{}await new Promise(r=>setTimeout(r,100));}
  browser=await chromium.launch({channel:'chrome',headless:true});
  const page=await browser.newPage({viewport:{width:1500,height:1000}});page.on('pageerror',e=>errors.push(e.message));
  await page.addInitScript(()=>sessionStorage.setItem('flytastic:return','/?colors-test-return=1'));
  await page.route(base+'/?colors-test-return=1',route=>route.fulfill({contentType:'text/html',body:'<!doctype html><title>Return</title>'}));
  let preparations=0;const uploads=[];
  page.on('request',r=>{if(r.url().endsWith('/prepare'))preparations++;if(r.url().endsWith('/save'))uploads.push(r.postDataJSON());});
  await page.addInitScript(()=>{window.EyeDropper=class {open(){window.pickedWithActivation=navigator.userActivation.isActive;return window.cancelPicker?Promise.reject(new DOMException('Cancelled','AbortError')):Promise.resolve({sRGBHex:'#123456'});}};});
  const ready=()=>page.waitForFunction(()=>window.houseWorkshop?.state.views.modelReady&&!document.getElementById('open-autocomplete').disabled,null,{timeout:60000});
  const clean=async()=>{assert.notEqual(await page.locator('#status').getAttribute('data-error'),'true',await page.locator('#status').textContent());assert.equal(await page.evaluate(()=>window.houseWorkshop.state.views.error),'');};
  const perform=async id=>{await page.click('#'+id);await page.waitForFunction(()=>!document.getElementById('open-autocomplete').disabled,null,{timeout:60000});await ready();await clean();};
  const save=async()=>{await page.click('#save');await page.waitForURL(base+'/?colors-test-return=1');};
  const inspect=()=>page.evaluate(()=>{const s=window.houseWorkshop.state;return {id:s.id,colors:s.colors,uvs:Boolean(s.house.uvs),rect:Boolean(s.house.faces[0].rect),atlas:s.record?.atlas,working:Boolean(s.workingTexture),revision:s.views.textureRevision,face:s.faceId};});
  await page.goto(base+'/house-editor.html?demo=1');await ready();await clean();
  assert.equal(await page.locator('#face-color').isVisible(),true,'The swatch is visible before loading any photo');
  assert.equal(await page.locator('#face-color').isEnabled(),true);assert.equal(await page.locator('#set-color').isEnabled(),true);assert.equal(await page.locator('#set').isDisabled(),true);
  const duplicateIds=await page.evaluate(()=>{const ids=[...document.querySelectorAll('[id]')].map(e=>e.id);return ids.filter((id,i)=>ids.indexOf(id)!==i);});assert.deepEqual(duplicateIds,[],'Every editor control has a unique ID');
  const initial=await inspect();assert.equal(preparations,0);assert.equal(initial.uvs,false);assert.equal(initial.rect,false);assert.equal(initial.working,false);assert.equal(await page.locator('#atlas-preview').getAttribute('src'),null);
  const groups=await page.evaluate(async()=>{const s=window.houseWorkshop.state,{surfaceKind,faceColorKey}=await import('/house-geometry.js');return Object.fromEntries(['wall','roof'].map(kind=>[kind,s.house.faces.filter(f=>surfaceKind(s.house,f)===kind).map(f=>({id:f.id,key:faceColorKey(s.house,f)}))]));});
  await page.click('#select-color');assert.deepEqual(await page.evaluate(()=>window.houseWorkshop.state.selectedFaces),groups.wall.map(f=>f.id),'Select color includes unassigned faces using their default base color');
  await page.fill('#face-color','#ffffff');await page.click('#color-from-face');assert.equal(await page.inputValue('#face-color'),'#a6a194','From face copies the default base color without applying it');
  await page.click('#select-walls');assert.deepEqual(await page.evaluate(()=>window.houseWorkshop.state.selectedFaces),groups.wall.map(f=>f.id));
  await page.click('#face-eyedropper');assert.equal(await page.inputValue('#face-color'),'#123456');assert.equal(await page.evaluate(()=>window.pickedWithActivation),true);
  await page.evaluate(()=>window.cancelPicker=true);await page.click('#face-eyedropper');assert.equal(await page.inputValue('#face-color'),'#123456');await clean();
  assert.deepEqual((await inspect()).colors,{},'Picking a swatch does not apply it until Set color');
  await page.click('#set-color');assert.equal(preparations,0);assert.equal((await inspect()).revision,initial.revision,'Set color updates uniforms without rebuilding a model or photo texture');
  const wallColors=Object.fromEntries(groups.wall.map(f=>[f.key,'#123456']));assert.deepEqual((await inspect()).colors,wallColors);
  await page.click('#select-color');assert.deepEqual(await page.evaluate(()=>window.houseWorkshop.state.selectedFaces),groups.wall.map(f=>f.id),'Select color finds every matching face, including backfaces');
  await page.fill('#face-color','#fedcba');await page.click('#select-color');assert.deepEqual(await page.evaluate(()=>window.houseWorkshop.state.selectedFaces),[]);assert.equal(await page.locator('#color-from-face').isDisabled(),true,'From face is disabled for an empty selection');
  await page.click('#select-roofs');assert.deepEqual(await page.evaluate(()=>window.houseWorkshop.state.selectedFaces),groups.roof.map(f=>f.id));
  // Adjust the heuristic selection to one face; applying a different color changes only that face.
  await page.evaluate(id=>window.houseWorkshop.selectFace(id),groups.roof[0].id);
  await page.fill('#face-color','#aabbcc');await page.locator('#face-color').press('Tab');await page.click('#set-color');
  const expectedColors={...wallColors,[groups.roof[0].key]:'#aabbcc'};assert.deepEqual((await inspect()).colors,expectedColors);
  await page.evaluate(async({roof,wall})=>{await window.houseWorkshop.selectFace(roof);await window.houseWorkshop.selectFace(wall,false,true);},{roof:groups.roof[0].id,wall:groups.wall[0].id});
  await page.fill('#face-color','#fedcba');await page.click('#color-from-face');assert.equal(await page.inputValue('#face-color'),'#aabbcc','From face uses the first selected face when the selection contains different colors');
  await page.click('#select-color');assert.deepEqual(await page.evaluate(()=>window.houseWorkshop.state.selectedFaces),[groups.roof[0].id]);assert.deepEqual((await inspect()).colors,expectedColors,'Copying and selecting colors do not recolor any faces');
  await save();assert.equal(uploads.at(-1).house,undefined);assert.equal(uploads.at(-1).atlas,undefined);assert.equal(uploads.at(-1).faces,undefined);
  const stored=()=>fetch(base+'/api/house-textures/'+initial.id).then(r=>r.json());
  const colorOnly=await stored();assert.equal(colorOnly.house,null);assert.equal(colorOnly.atlas,null);assert.deepEqual(colorOnly.colors,expectedColors);
  await page.goto(base+'/house-editor.html?id='+initial.id);await ready();assert.equal(preparations,0);assert.deepEqual((await inspect()).colors,colorOnly.colors);
  await page.evaluate(id=>window.houseWorkshop.selectFace(id),initial.face);
  const photo=await page.evaluate(()=>{const c=document.createElement('canvas');c.width=600;c.height=500;const x=c.getContext('2d');x.fillStyle='#cc6633';x.fillRect(0,0,c.width,c.height);return c.toDataURL().split(',')[1];});
  await page.setInputFiles('#photo',{name:'wall.png',mimeType:'image/png',buffer:Buffer.from(photo,'base64')});await page.waitForFunction(()=>!document.getElementById('set').disabled);
  assert.equal(preparations,0,'Loading a photo does not create a UV map');
  await perform('set');assert.equal(preparations,1);assert.equal((await inspect()).uvs,true);
  const texturePixels=await page.evaluate(()=>{
    const s=window.houseWorkshop.state,pixels=s.workingTexture.getContext('2d').getImageData(0,0,s.house.size,s.house.size).data;
    let transparent=0,opaque=0;for(let at=3;at<pixels.length;at+=4){if(!pixels[at])transparent++;if(pixels[at]===255)opaque++;}
    return {transparent,opaque,data:s.workingTexture.toDataURL(),selected:s.stagedFaces};
  });assert.ok(texturePixels.transparent>1000000);assert.ok(texturePixels.opaque>1000);
  await page.fill('#face-color','#44aa66');await page.locator('#face-color').press('Tab');await page.click('#set-color');
  assert.equal(await page.evaluate(()=>window.houseWorkshop.state.workingTexture.toDataURL()),texturePixels.data,'Base color changes never modify photo pixels');
  await save();const textured=await stored();assert.ok(textured.atlas.endsWith('.png'));assert.equal(uploads.at(-1).atlas.startsWith('data:image/png;'),true);
  const pngResponse=await fetch(base+textured.atlas);assert.equal(pngResponse.headers.get('content-type'),'image/png');
  const savedBytes=Buffer.from(await pngResponse.arrayBuffer());
  await page.goto(base+'/house-editor.html?id='+initial.id);await ready();assert.equal(preparations,1,'Reopening keeps an existing UV map');
  const rev=(await inspect()).revision;
  await page.click('#select-walls');await page.fill('#face-color','#cc2288');await page.locator('#face-color').press('Tab');await page.click('#set-color');assert.equal((await inspect()).revision,rev);
  // Check actual rendered pixels on an untextured wall, rather than just shader source.
  await page.click('#deselect-all');await page.waitForTimeout(200);
  const pixelPoint=await page.evaluate(async()=>{
    const s=window.houseWorkshop.state,{surfaceKind}=await import('/house-geometry.js'),v=window.houseWorkshop.viewer;
    const f=s.house.faces.find(f=>s.views.projectedFaces.includes(f.id)&&surfaceKind(s.house,f)==='wall'&&!s.record.edits[f.id]);
    if(!f)return null;const t=s.house.mesh[f.members[0]].points,p=[0,1,2].map(k=>s.house.origin[k]+t.reduce((a,p)=>a+p[k]/3,0));
    const q=Cesium.SceneTransforms.worldToWindowCoordinates(v.scene,new Cesium.Cartesian3(...p)),r=v.canvas.getBoundingClientRect();return {x:Math.round(r.left+q.x),y:Math.round(r.top+q.y)};
  });
  assert.ok(pixelPoint,'An untextured visible wall is available for the render check');
  if(pixelPoint){const shot=await page.screenshot();const pixel=await page.evaluate(async({data,p})=>{const i=new Image();i.src='data:image/png;base64,'+data;await i.decode();const c=document.createElement('canvas');c.width=i.width;c.height=i.height;const x=c.getContext('2d');x.drawImage(i,0,0);return [...x.getImageData(p.x,p.y,1,1).data];},{data:shot.toString('base64'),p:pixelPoint});assert.ok(pixel[0]>pixel[1]*1.5&&pixel[2]>pixel[1]*1.5,'Untextured walls render the changed pink base color: '+pixel);}
  await save();const recolored=await stored();assert.equal(recolored.atlas,textured.atlas);assert.deepEqual(Buffer.from(await(await fetch(base+recolored.atlas)).arrayBuffer()),savedBytes);assert.equal(uploads.at(-1).atlas,undefined);
  await page.goto(base+'/house-editor.html?id='+initial.id);await ready();
  await page.click('#open-autocomplete');
  const swatches=await inspect();await perform('reset-textures');assert.equal((await inspect()).working,false);assert.deepEqual((await inspect()).colors,swatches.colors);
  await perform('undo-textures');assert.equal(await page.evaluate(()=>window.houseWorkshop.state.resetTextures),false);
  await perform('reset-textures');await page.click('#close-autocomplete');await save();
  const reset=await stored();assert.equal(reset.house,null);assert.equal(reset.atlas,null);assert.deepEqual(reset.edits,{});assert.deepEqual(reset.colors,recolored.colors);
  await page.goto(base+'/house-editor.html?id='+initial.id);await ready();assert.equal((await inspect()).uvs,false);assert.equal(preparations,1,'Reopening a reset house does not generate UVs');
  await page.evaluate(()=>{delete window.EyeDropper;});
  // Refresh controls through an ordinary color edit after simulating an unsupported browser.
  await page.fill('#face-color','#336699');await page.locator('#face-color').press('Tab');
  await page.click('#open-autocomplete');
  assert.equal(await page.locator('#face-eyedropper').isDisabled(),true);assert.equal(await page.locator('#eyedropper-help').isVisible(),true);
  await page.click('#close-autocomplete');await page.screenshot({path:path.join(directory,'house-colors.png')});
  for(const size of [{width:390,height:844},{width:320,height:568},{width:844,height:390}]){
    await page.setViewportSize(size);await page.waitForTimeout(150);assert.equal(await page.locator('#face-color').isVisible(),true);
    const layout=await page.evaluate(()=>({overflow:document.documentElement.scrollWidth>innerWidth,elements:[...document.querySelectorAll('body *')].filter(e=>e.getBoundingClientRect().right>innerWidth+1).map(e=>({id:e.id,tag:e.tagName,right:e.getBoundingClientRect().right})).slice(0,15)}));
    assert.equal(layout.overflow,false,JSON.stringify({size,...layout}));
  }
  await page.click('#open-autocomplete');
  for(const size of [{width:390,height:844},{width:320,height:568},{width:844,height:390}]){await page.setViewportSize(size);const bounds=await page.locator('#autocomplete').boundingBox();assert.ok(bounds.x>=0&&bounds.y>=0&&bounds.x+bounds.width<=size.width&&bounds.y+bounds.height<=size.height);}
  const url=page.url();await page.keyboard.press('Escape');assert.equal(page.url(),url);assert.equal(await page.locator('#autocomplete').isVisible(),false);
  assert.deepEqual(errors,[]);console.log('House colors browser checks passed: per-face colors, roof/wall selection with manual correction, color-only storage, deferred UVs, eyedropper integration and cancellation, transparent PNGs, live recoloring, reset/undo, save/reopen and mobile layouts.');
}catch(e){console.error(logs);throw e;}finally{await browser?.close();server?.kill();}
