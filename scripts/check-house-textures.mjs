import assert from 'node:assert/strict';
import {chromium} from 'playwright';
import {spawn} from 'node:child_process';
import {mkdir,writeFile,readFile,readdir} from 'node:fs/promises';
import {createHash} from 'node:crypto';
import path from 'node:path';
import {wgsToSwiss} from '../public/swiss-coordinates.js';
import {cameraHash} from '../public/camera-state.js';
import {compactHouse} from '../public/house-layout.js';
import {sourceKey} from '../public/house-source.js';

const port=process.env.TEST_PORT||'3042',base='http://127.0.0.1:'+port,dir=path.resolve('.local/house-test-'+Date.now()),ownerKey='browser-test-owner-key';
await mkdir(dir,{recursive:true});let server,browser,logs='';
async function start(){server=spawn(process.execPath,['server.mjs'],{env:{...process.env,PORT:port,FLYTASTIC_TEXTURES:dir,FLYTASTIC_OWNER_KEY:ownerKey},windowsHide:true,stdio:['ignore','pipe','pipe']});server.stdout.on('data',b=>logs+=b);server.stderr.on('data',b=>logs+=b);for(let i=0;i<60;i++){try{if((await fetch(base+'/api/models')).ok)return;}catch{}await new Promise(r=>setTimeout(r,100));}throw Error(logs);}
async function unlockOwner(page){await page.evaluate(()=>document.getElementById('review-dialog').showModal());await page.fill('#owner-key',ownerKey);await page.getByRole('button',{name:'Unlock owner controls'}).click();await page.waitForFunction(()=>window.houseWorkshop.state.user?.role==='owner');}
async function waitSaved(page,revision){await page.waitForFunction(r=>window.houseWorkshop.state.record?.revision===r&&document.getElementById('atlas-preview').getAttribute('src')===window.houseWorkshop.state.record.atlas&&!document.getElementById('faces').disabled,revision,{timeout:60000});}
async function configureReturn(context) {
  await context.addInitScript(()=>{try{sessionStorage.setItem('flytastic:return','/?texture-test-return=1');}catch{}});
  await context.route(base+'/?texture-test-return=1',route=>route.fulfill({contentType:'text/html',body:'<!doctype html><title>Flytastic</title>Landscape return'}));
}
async function saveAndReopen(page,revision) {
  const id=await page.evaluate(()=>window.houseWorkshop.state.id);
  await page.click('#save');await page.waitForURL(base+'/?texture-test-return=1');
  await page.goto(base+'/house-editor.html?id='+id);await page.waitForFunction(()=>window.houseWorkshop?.state.views.modelReady);
  await waitSaved(page,revision);
}
const renderingDifference=(page,before,after)=>page.evaluate(async images=>{const decoded=await Promise.all(images.map(async data=>{const image=new Image();image.src='data:image/png;base64,'+data;await image.decode();const c=document.createElement('canvas');c.width=image.width;c.height=image.height;const ctx=c.getContext('2d');ctx.drawImage(image,0,0);return ctx.getImageData(0,0,c.width,c.height).data;}));let difference=0;for(let i=0;i<decoded[0].length;i++)if(i%4!==3)difference+=Math.abs(decoded[0][i]-decoded[1][i]);return difference/(decoded[0].length*.75);},[before.toString('base64'),after.toString('base64')]);
const selectFace=(page,id)=>page.evaluate(id=>window.houseWorkshop.selectFace(id),id);
const handle=(page,y)=>page.evaluate(y=>{document.getElementById('handle').value='1';const input=document.getElementById('handle-y');input.value=y;input.dispatchEvent(new Event('change'));},y);
const openReview=page=>page.evaluate(()=>document.getElementById('review-dialog').showModal());
const samples=async(page,faceId)=>page.evaluate(async id=>{
  const {faceToAtlas}=await import('/house-geometry.js'),s=window.houseWorkshop.state,f=s.house.faces.find(f=>f.id===id),image=new Image();image.src=s.record.atlas;await image.decode();
  const c=document.createElement('canvas');c.width=c.height=image.width;const ctx=c.getContext('2d');ctx.drawImage(image,0,0);
  return [[1/3,1/3,1/3],[.6,.2,.2],[.2,.6,.2]].map(weights=>{const p=[0,1].map(i=>f.points[0].reduce((n,p,j)=>n+p[i]*weights[j],0)),q=faceToAtlas(f,p);return [...ctx.getImageData(Math.floor(q[0]*image.width/s.house.size),Math.floor(q[1]*image.height/s.house.size),1,1).data];});
},faceId);
try {
  await start();browser=await chromium.launch({channel:'chrome',headless:true});
  const context=await browser.newContext({viewport:{width:1500,height:1000}}),page=await context.newPage(),errors=[],uploads=[];
  await configureReturn(context);
  context.on('page',p=>p.on('pageerror',e=>errors.push(e.message)));page.on('pageerror',e=>errors.push(e.message));
  context.on('request',r=>{if(r.url().endsWith('/save'))uploads.push(r.postDataJSON());});
  await page.goto(base+'/house-editor.html?demo=1');await page.waitForFunction(()=>window.houseWorkshop?.state.views.modelReady,null,{timeout:60000});
  assert.equal(await page.locator('.cesium-viewer').count(),1,'Editor runs one landscape viewer');
  assert.equal(await page.locator('#faces option').count(),6);
  assert.equal(await page.locator('#camera-photo').getAttribute('capture'),'environment');
  assert.equal(await page.locator('.actions button,.actions a').count(),4);
  const layout=await page.evaluate(()=>window.houseWorkshop.state.house);assert.equal(layout.size,4096);
  await page.reload();await page.waitForFunction(()=>window.houseWorkshop?.state.views.modelReady);assert.deepEqual(await page.evaluate(()=>window.houseWorkshop.state.house),layout);
  const firstFace=await page.evaluate(()=>window.houseWorkshop.state.faceId),other=layout.faces.find(f=>f.id!==firstFace).id;
  const photo=await page.evaluate(()=>{const c=document.createElement('canvas');c.width=600;c.height=500;const x=c.getContext('2d');x.fillStyle='#ca451e';x.fillRect(0,0,600,500);x.fillStyle='#fff';x.fillRect(80,60,150,180);x.fillStyle='#154a9b';x.fillRect(360,260,160,180);return c.toDataURL('image/png').split(',')[1];});
  const loadPhoto=p=>p.setInputFiles('#photo',{name:'facade.png',mimeType:'image/png',buffer:Buffer.from(photo,'base64')});
  await loadPhoto(page);await page.waitForFunction(()=>!document.getElementById('save').disabled);
  const originalAtlas=await page.locator('#atlas-preview').getAttribute('src');
  await handle(page,120);const firstAlignment=await page.evaluate(()=>window.houseWorkshop.state.handles);
  await selectFace(page,other);await handle(page,145);const otherAlignment=await page.evaluate(()=>window.houseWorkshop.state.handles);
  await selectFace(page,firstFace);assert.deepEqual(await page.evaluate(()=>window.houseWorkshop.state.handles),firstAlignment);
  assert.equal(await page.locator('#atlas-preview').getAttribute('src'),originalAtlas,'The saved baseline remains unchanged during live adjustment');
  assert.ok(await page.evaluate(()=>window.houseWorkshop.state.views.liveRevision>0));assert.equal(uploads.length,0,'Dragging never uploads or creates public revisions');
  await page.waitForTimeout(150);const liveFirst=await page.locator('#building-view canvas').screenshot();
  await saveAndReopen(page,1);await page.waitForTimeout(150);const savedFirst=await page.locator('#building-view canvas').screenshot();
  const colorDifference=await renderingDifference(page,liveFirst,savedFirst);
  assert.ok(colorDifference<3,`The live GPU preview matches the saved perspective and photo orientation (mean RGB error ${colorDifference})`);
  const savedId=await page.evaluate(()=>window.houseWorkshop.state.id);
  const firstPixels=await samples(page,firstFace);assert.equal(await page.locator('#atlas-preview').evaluate(i=>i.naturalWidth),4096);
  await selectFace(page,other);await loadPhoto(page);await page.waitForFunction(()=>!document.getElementById('save').disabled);await handle(page,145);
  await saveAndReopen(page,2);const preserved=await samples(page,firstFace);
  firstPixels.forEach((p,i)=>p.forEach((v,j)=>assert.ok(Math.abs(v-preserved[i][j])<=15,'Other faces retain their pixels')));
  assert.equal(await page.evaluate(()=>window.houseWorkshop.state.user),null);
  const cancel=await context.newPage();await cancel.goto(base+'/house-editor.html?id='+savedId);await cancel.waitForFunction(()=>window.houseWorkshop?.state.views.modelReady);
  const unchanged=await (await fetch(base+'/api/house-textures/'+savedId)).json(),uploadCount=uploads.length;
  const savedView=await cancel.locator('#building-view canvas').screenshot();
  await loadPhoto(cancel);await cancel.waitForFunction(()=>window.houseWorkshop.state.views.liveFace>=0);await cancel.waitForTimeout(150);
  const withPhoto=await cancel.locator('#building-view canvas').screenshot();assert.ok(!withPhoto.equals(savedView),'Photo immediately changes the rendered house');
  const grip=await cancel.evaluate(()=>{const s=window.houseWorkshop.state,r=document.getElementById('alignment').getBoundingClientRect(),c=document.getElementById('alignment'),p=s.handles[1];return {x:r.left+(p[0]*s.view.scale+s.view.x)*r.width/c.width,y:r.top+(p[1]*s.view.scale+s.view.y)*r.height/c.height};});
  const liveBefore=await cancel.evaluate(()=>window.houseWorkshop.state.views.liveRevision);
  await cancel.mouse.move(grip.x,grip.y);await cancel.mouse.down();await cancel.mouse.move(grip.x-45,grip.y+55,{steps:8});
  await cancel.waitForFunction(n=>window.houseWorkshop.state.views.liveRevision>n,liveBefore);
  const whilePulling=await cancel.locator('#building-view canvas').screenshot();assert.ok(!whilePulling.equals(withPhoto),'The house updates before releasing the handle');
  await cancel.mouse.up();assert.equal(uploads.length,uploadCount);
  assert.equal((await (await fetch(base+'/api/house-textures/'+savedId)).json()).atlas,unchanged.atlas);
  assert.equal(await cancel.locator('#back-to-flytastic').textContent(),'Verwerfen');
  await cancel.click('#back-to-flytastic');await cancel.waitForURL(base+'/?texture-test-return=1');
  const afterCancel=await (await fetch(base+'/api/house-textures/'+savedId)).json();assert.equal(afterCancel.atlas,unchanged.atlas);assert.equal(afterCancel.revision,unchanged.revision);
  await cancel.goto(base+'/house-editor.html?id='+savedId);await cancel.waitForFunction(()=>window.houseWorkshop?.state.views.modelReady);assert.equal(await cancel.evaluate(()=>window.houseWorkshop.state.views.liveFace),-1);
  const cancelledView=await cancel.locator('#building-view canvas').screenshot();await writeFile(path.join(dir,'cancel-before.png'),savedView);await writeFile(path.join(dir,'cancel-after.png'),cancelledView);
  const cancelDifference=await renderingDifference(cancel,savedView,cancelledView);assert.ok(cancelDifference<1,`Discard restores the saved texture (mean RGB error ${cancelDifference}; outlines may rasterize differently)`);
  await cancel.close();
  await unlockOwner(page);await page.waitForFunction(()=>document.getElementById('review-count').textContent.includes('1 Haus'));assert.match(await page.locator('#review-count').textContent(),/1 Haus/);
  await page.click('#publish');await page.waitForFunction(()=>window.houseWorkshop.state.record.finalized&&!window.houseWorkshop.state.record.pendingReview);
  const approvedAtlas=await page.locator('#atlas-preview').getAttribute('src');
  const contributor=await browser.newContext({viewport:{width:390,height:844},isMobile:true,hasTouch:true,deviceScaleFactor:2}),cp=await contributor.newPage();cp.on('pageerror',e=>errors.push(e.message));
  await configureReturn(contributor);
  await cp.goto(base+'/house-editor.html?id='+savedId);await cp.waitForFunction(()=>window.houseWorkshop?.state.views.modelReady);
  await loadPhoto(cp);await cp.waitForFunction(()=>!document.getElementById('save').disabled);
  // Simulate two fingers on the photo; no handle movement or page scrolling is involved.
  const before=await cp.evaluate(()=>window.houseWorkshop.state.view.scale);
  const touch=await contributor.newCDPSession(cp),photoBox=await cp.locator('#alignment').boundingBox(),touchY=photoBox.y+photoBox.height/2;
  await touch.send('Input.dispatchTouchEvent',{type:'touchStart',touchPoints:[{x:photoBox.x+100,y:touchY,id:1},{x:photoBox.x+200,y:touchY,id:2}]});
  await touch.send('Input.dispatchTouchEvent',{type:'touchMove',touchPoints:[{x:photoBox.x+70,y:touchY,id:1},{x:photoBox.x+260,y:touchY,id:2}]});
  await touch.send('Input.dispatchTouchEvent',{type:'touchEnd',touchPoints:[]});await touch.detach();
  assert.ok(await cp.evaluate(before=>window.houseWorkshop.state.view.scale>before,before),'Pinch zoom enlarges the photograph');
  await saveAndReopen(cp,3);await loadPhoto(cp);await cp.waitForFunction(()=>!document.getElementById('save').disabled);
  const manifest=await (await fetch(base+'/api/house-textures')).json();assert.equal(manifest[0].revision,3,'Public landscape follows new drafts');
  assert.equal((await (await fetch(base+'/api/house-textures/'+savedId+'?slot=rendered')).json()).atlas,approvedAtlas,'Approval remains available as fallback');
  const staleDiscard=await page.evaluate(async()=>{const r=window.houseWorkshop.state.record;return (await fetch(`/api/house-textures/${r.id}/discard`,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({revision:r.revision,baseRevision:r.latest})})).status;});assert.equal(staleDiscard,409,'Stale owner review cannot discard unseen contributions');
  await page.click('#reload');await waitSaved(page,3);
  await page.click('#inspect-approved');await page.waitForFunction(()=>window.houseWorkshop.state.record.slot==='rendered'&&!document.getElementById('review-dialog').open);assert.equal(await page.evaluate(()=>window.houseWorkshop.state.record.slot),'rendered');assert.equal(await page.locator('#save').isDisabled(),true);
  await openReview(page);await page.click('#inspect-draft');await page.waitForFunction(()=>window.houseWorkshop.state.record.slot==='draft'&&!document.getElementById('review-dialog').open);assert.equal(await page.evaluate(()=>window.houseWorkshop.state.record.slot),'draft');
  await openReview(page);await page.click('#discard');await page.waitForFunction(()=>!window.houseWorkshop.state.record.pendingReview);
  assert.equal(await page.locator('#atlas-preview').getAttribute('src'),approvedAtlas);assert.equal(await page.evaluate(()=>Boolean(window.houseWorkshop.state.handles)),false,'Discard clears staged photo alignment');
  // A stale contributor must reload before saving after the discard.
  await cp.click('#save');await cp.waitForFunction(()=>document.getElementById('status').dataset.error==='true');assert.match(await cp.locator('#status').textContent(),/Reload/);
  await cp.reload();await cp.waitForFunction(()=>window.houseWorkshop?.state.views.modelReady);await loadPhoto(cp);await cp.waitForFunction(()=>!document.getElementById('save').disabled);
  await saveAndReopen(cp,5);await loadPhoto(cp);await cp.waitForFunction(()=>!document.getElementById('save').disabled);
  // Snapshot portrait and landscape at physical phone proportions.
  for(const [name,size] of [['portrait',{width:390,height:844}],['landscape',{width:844,height:390}],['small',{width:320,height:568}]]){
    await cp.setViewportSize(size);await cp.waitForTimeout(150);
    const boxes=await cp.evaluate(()=>({building:document.querySelector('.building').getBoundingClientRect().toJSON(),photo:document.getElementById('photo-dropzone').getBoundingClientRect().toJSON(),actions:document.querySelector('.actions').getBoundingClientRect().toJSON(),overflow:document.documentElement.scrollWidth>innerWidth}));
    assert.equal(boxes.overflow,false);assert.ok(boxes.actions.bottom<=size.height+1);assert.ok(boxes.photo.height>80);
    if(size.height>size.width)assert.ok(boxes.building.bottom<=boxes.photo.top);else assert.ok(boxes.building.right<=boxes.photo.left);
    await cp.screenshot({path:path.join(dir,'editor-'+name+'.png')});
  }
  // Review-only entry works before a building has been selected.
  const review=await context.newPage();await review.goto(base+'/house-editor.html?review=1');await review.waitForFunction(()=>document.getElementById('reviews').children.length===1);
  await review.locator('#reviews a').click();await review.waitForFunction(()=>window.houseWorkshop?.state.views.modelReady);await review.click('#review-close');await review.click('#selected-face');
  await review.click('#publish');await review.waitForFunction(()=>!window.houseWorkshop.state.record.pendingReview);
  for(const upload of uploads){assert.equal(upload.image,undefined);assert.equal(upload.handles,undefined);assert.equal(upload.house.mesh,undefined);}
  // Viewer chrome: inspect layout and menu behavior using the available local original data.
  const map=await context.newPage();await map.goto(base+'/?model=original&detail=0');await map.waitForFunction(()=>window.flytastic?.ready,null,{timeout:60000});
  await map.setViewportSize({width:390,height:844});await map.click('#view-menu');assert.equal(await map.locator('#view-options').isVisible(),true);
  await map.click('#view-menu');assert.equal(await map.locator('#view-options').isVisible(),false);
  for(const [name,size] of [['portrait',{width:390,height:844}],['landscape',{width:844,height:390}],['small',{width:320,height:568}]]){
    await map.setViewportSize(size);await map.waitForTimeout(100);
    const boxes=await map.evaluate(()=>['.place-search','#locate','.telemetry','.flight-controls'].map(s=>document.querySelector(s).getBoundingClientRect().toJSON()));
    boxes.forEach(b=>assert.ok(b.left>=0&&b.top>=0&&b.right<=size.width+1&&b.bottom<=size.height+1));
    assert.ok(boxes[1].right<=boxes[2].left,'Location and telemetry do not overlap');await map.screenshot({path:path.join(dir,'map-'+name+'.png')});
  }
  assert.deepEqual(errors,[]);await writeFile(path.join(dir,'report.json'),JSON.stringify({passed:true,id:savedId,checks:['one landscape viewer','frozen UVs','four-handle perspective','per-face working alignment','live preview during dragging','save and exit','cancel without writes','4K face saves','preserved other faces','pinch zoom','public drafts','protected approval fallback','stale discard protection','discard and resume editing','owner comparison','review queue','phone layouts','minimal map chrome'],errors},null,2));
  console.log(`House texture and mobile UI pipeline passed. Artifacts: ${dir}`);
} finally {await browser?.close();server?.kill();}
