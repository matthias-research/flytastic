import assert from 'node:assert/strict';
import {chromium} from 'playwright';
import {spawn} from 'node:child_process';
import {mkdir,writeFile} from 'node:fs/promises';
import path from 'node:path';

const port=process.env.TEST_PORT||'3042',base=`http://127.0.0.1:${port}`,directory=path.resolve('.local/house-test-'+Date.now()),ownerKey='browser-test-owner-key';
await mkdir(directory,{recursive:true});let server,browser,logs='';const errors=[],uploads=[];
async function start(){
  server=spawn(process.execPath,['server.mjs'],{env:{...process.env,PORT:port,FLYTASTIC_TEXTURES:directory,FLYTASTIC_OWNER_KEY:ownerKey},windowsHide:true,stdio:['ignore','pipe','pipe']});
  server.stdout.on('data',b=>logs+=b);server.stderr.on('data',b=>logs+=b);
  for(let i=0;i<80;i++){try{if((await fetch(base+'/api/models')).ok)return;}catch{}await new Promise(r=>setTimeout(r,100));}throw Error(logs);
}
async function setupContext(options={}){
  const context=await browser.newContext(options);
  await context.addInitScript(()=>{try{sessionStorage.setItem('flytastic:return','/?texture-test-return=1');}catch{}});
  await context.route(base+'/?texture-test-return=1',route=>route.fulfill({contentType:'text/html',body:'<!doctype html><title>Landscape return</title>'}));
  context.on('page',page=>page.on('pageerror',e=>errors.push(e.message)));
  context.on('request',r=>{if(r.url().endsWith('/save'))uploads.push(r.postDataJSON());});return context;
}
async function openEditor(context,id){const page=await context.newPage();await page.goto(base+'/house-editor.html'+(id?'?id='+id:'?demo=1'));await page.waitForFunction(()=>window.houseWorkshop?.state.views.modelReady,null,{timeout:60000});return page;}
const record=id=>fetch(base+'/api/house-textures/'+id).then(r=>r.json());
const alignment=page=>page.evaluate(()=>{const {handles,view}=window.houseWorkshop.state;return {handles,view,screen:handles?.map(([x,y])=>[x*view.scale+view.x,y*view.scale+view.y])};});
const fixed=(a,b)=>a.screen.forEach((p,i)=>p.forEach((v,j)=>assert.ok(Math.abs(v-b.screen[i][j])<1e-6,'Photo navigation keeps the face handles fixed in the panel')));
async function loadPhoto(page,color='#cc481e'){
  const data=await page.evaluate(color=>{const c=document.createElement('canvas');c.width=600;c.height=500;const x=c.getContext('2d');x.fillStyle=color;x.fillRect(0,0,600,500);x.fillStyle='#fff';x.fillRect(70,70,120,130);x.fillStyle='#172b4c';x.fillRect(400,300,130,150);return c.toDataURL().split(',')[1];},color);
  await page.setInputFiles('#photo',{name:'facade.png',mimeType:'image/png',buffer:Buffer.from(data,'base64')});
  await page.waitForFunction(()=>!document.getElementById('set').disabled);
}
async function clickFace(page,id){
  const cameraPose=()=>page.evaluate(()=>{const c=window.houseWorkshop.viewer.camera;return [c.positionWC,c.directionWC,c.upWC].flatMap(p=>[p.x,p.y,p.z]);});
  const beforeCamera=await cameraPose();
  const point=await page.evaluate(id=>{const s=window.houseWorkshop.state,f=s.house.faces.find(f=>f.id===id),t=s.house.mesh[f.members[0]].points,v=window.houseWorkshop.viewer;
    const p=[0,1,2].map(i=>s.house.origin[i]+t.reduce((sum,p)=>sum+p[i],0)/3),q=Cesium.SceneTransforms.worldToWindowCoordinates(v.scene,new Cesium.Cartesian3(...p)),r=v.canvas.getBoundingClientRect();return {x:r.left+q.x,y:r.top+q.y};},id);
  await page.mouse.click(point.x,point.y);await page.waitForFunction(id=>window.houseWorkshop.state.faceId===id,id);
  const afterCamera=await cameraPose();beforeCamera.forEach((v,i)=>assert.ok(Math.abs(v-afterCamera[i])<1e-8,'Selecting a face never changes the left camera or zoom'));
  const scaleCheck=await page.evaluate(async()=>{
    const s=window.houseWorkshop.state,c=document.getElementById('alignment'),{projectHouse,projectedFaceFrame}=await import('/house-projection.js'),camera=window.houseWorkshop.viewer.camera,xyz=p=>[p.x,p.y,p.z];
    const projection=projectHouse(s.house,{position:xyz(camera.positionWC).map((v,i)=>v-s.house.origin[i]),direction:xyz(camera.directionWC),up:xyz(camera.upWC)});
    const frame=projectedFaceFrame(s.house,s.house.faces.find(f=>f.id===s.faceId),projection),scale=Math.min((c.width-60)*.76/projection.bounds[2],(c.height-60)*.76/projection.bounds[3]);
    return {actual:s.handles.map(([x,y])=>[x*s.view.scale+s.view.x,y*s.view.scale+s.view.y]),expected:frame.map(([x,y])=>[c.width/2+(x-.5)*projection.bounds[2]*scale,c.height/2+(y-.5)*projection.bounds[3]*scale])};
  });
  scaleCheck.expected.forEach((p,i)=>p.forEach((v,j)=>assert.ok(Math.abs(v-scaleCheck.actual[i][j])<1e-6,'Selected face retains its size and position within the full-house projection')));
}
async function setFace(page){
  const before=await alignment(page),url=page.url(),revision=await page.evaluate(()=>window.houseWorkshop.state.views.textureRevision);
  await page.click('#set');
  await page.waitForFunction(revision=>window.houseWorkshop.state.views.textureRevision>revision||document.getElementById('status').dataset.error==='true',revision,{timeout:60000});
  assert.notEqual(await page.locator('#status').getAttribute('data-error'),'true',await page.locator('#status').textContent());
  await page.waitForFunction(()=>window.houseWorkshop.state.views.modelReady&&!document.getElementById('set').disabled);
  assert.equal(page.url(),url,'Set stays in the texture editor');assert.deepEqual(await alignment(page),before,'Set keeps the alignment and photo view');
}
async function saveAndExit(page,revision){
  const {id,faces}=await page.evaluate(()=>({id:window.houseWorkshop.state.id,faces:window.houseWorkshop.state.stagedFaces}));
  await page.click('#save');await page.waitForURL(base+'/?texture-test-return=1');
  assert.deepEqual(uploads.at(-1).faces,faces,'Only explicitly Set faces are uploaded');const saved=await record(id);assert.equal(saved.revision,revision);return saved;
}
async function samples(page,which,ids){return page.evaluate(async({which,ids})=>{
  const s=window.houseWorkshop.state,{faceToAtlas}=await import('/house-geometry.js');let canvas=s.workingTexture;
  if(which!=='working'){const image=new Image();image.src=which==='opening'?s.openingTexture:s.record.atlas;await image.decode();canvas=document.createElement('canvas');canvas.width=image.width;canvas.height=image.height;canvas.getContext('2d').drawImage(image,0,0);}
  const ctx=canvas.getContext('2d'),scale=canvas.width/s.house.size;
  return ids.map(id=>{const face=s.house.faces.find(f=>f.id===id);return [[1/3,1/3,1/3],[.6,.2,.2],[.2,.6,.2]].map(weights=>{const p=[0,1].map(i=>face.points[0].reduce((n,p,j)=>n+p[i]*weights[j],0)),q=faceToAtlas(face,p);return [...ctx.getImageData(Math.floor(q[0]*scale),Math.floor(q[1]*scale),1,1).data];});});
},{which,ids});}
const visible=page=>page.evaluate(()=>window.houseWorkshop.state.views.projectedFaces);
async function unlock(page){await page.evaluate(()=>document.getElementById('review-dialog').showModal());await page.fill('#owner-key',ownerKey);await page.getByRole('button',{name:'Unlock owner controls'}).click();await page.waitForFunction(()=>window.houseWorkshop.state.user?.role==='owner');}
try{
  await start();browser=await chromium.launch({channel:'chrome',headless:true});
  const context=await setupContext({viewport:{width:1500,height:1000}}),page=await openEditor(context);
  const initial=await page.evaluate(()=>({id:window.houseWorkshop.state.id,house:window.houseWorkshop.state.house,face:window.houseWorkshop.state.faceId})),id=initial.id,allFaces=initial.house.faces.map(f=>f.id);
  assert.equal(initial.house.size,4096);assert.equal(await page.locator('.cesium-viewer').count(),1);
  assert.equal(await page.locator('#mode-house,#mode-side,#preview').count(),0);
  assert.deepEqual(await page.locator('.actions').locator('button,a').allTextContents(),['Kamera','Datei','Set','Speichern','Verwerfen']);
  assert.equal(await page.locator('#set').isDisabled(),true);assert.equal(await page.locator('#save').isDisabled(),true);
  assert.equal(await page.evaluate(()=>window.houseWorkshop.state.views.selectedFace),initial.face);
  await loadPhoto(page);assert.equal(await page.locator('#save').isDisabled(),true,'A photo alone is not saved until Set');
  const frameTest=await page.evaluate(async()=>{const s=window.houseWorkshop.state,{projectedFaceFrame}=await import('/house-projection.js');const camera=window.houseWorkshop.viewer.camera,xyz=p=>[p.x,p.y,p.z],{projectHouse}=await import('/house-projection.js');
    const projection=projectHouse(s.house,{position:xyz(camera.positionWC).map((v,i)=>v-s.house.origin[i]),direction:xyz(camera.directionWC),up:xyz(camera.upWC)}),face=s.house.faces.find(f=>f.id===s.faceId),frame=projectedFaceFrame(s.house,face,projection);
    return {frame,handles:s.handles};});assert.equal(frameTest.frame.length,4);assert.equal(frameTest.handles.length,4);
  const beforePan=await alignment(page),box=await page.locator('#alignment').boundingBox();
  await page.mouse.move(box.x+box.width/2,box.y+box.height/2);await page.mouse.down();await page.mouse.move(box.x+box.width/2+35,box.y+box.height/2-20,{steps:5});await page.mouse.up();fixed(beforePan,await alignment(page));
  const beforeZoom=await alignment(page);await page.mouse.wheel(0,-70);await page.waitForFunction(s=>window.houseWorkshop.state.view.scale>s,beforeZoom.view.scale);fixed(beforeZoom,await alignment(page));
  const beforeOrbit=await alignment(page),outlineBefore=await page.locator('#alignment').screenshot();
  await page.evaluate(()=>window.houseWorkshop.viewer.camera.rotateRight(.1));await page.waitForTimeout(150);
  assert.deepEqual(await alignment(page),beforeOrbit,'Camera orbit retains the current handles and photo view');
  assert.ok(!outlineBefore.equals(await page.locator('#alignment').screenshot()),'The projected face follows the camera');
  const first=await page.evaluate(()=>window.houseWorkshop.state.faceId),other=allFaces.filter(f=>f!==first),beforeOthers=await samples(page,'opening',other),openingFirst=await samples(page,'opening',[first]);
  await setFace(page);assert.equal(uploads.length,0,'Set never uploads');assert.equal(await record(id),null,'Set does not create a persisted texture');
  assert.deepEqual(await page.evaluate(()=>window.houseWorkshop.state.stagedFaces),[first]);
  assert.deepEqual(await samples(page,'working',other),beforeOthers,'Set changes only the selected face');
  const firstSet=await samples(page,'working',[first]);assert.notDeepEqual(firstSet,openingFirst,'The selected face receives photo pixels');
  const second=(await visible(page)).find(f=>f!==first);await clickFace(page,second);
  assert.deepEqual((await alignment(page)).view,beforePan.view,'Choosing another face resets photo pan and zoom');
  assert.deepEqual(await page.evaluate(()=>window.houseWorkshop.state.stagedFaces),[first],'Changing faces preserves Set work');
  const freshFaceAlignment=await alignment(page);await clickFace(page,first);await clickFace(page,second);
  assert.deepEqual(await alignment(page),freshFaceAlignment,'Returning to a face starts with a fresh transform');
  await loadPhoto(page,'#356edb');await setFace(page);
  assert.deepEqual(await samples(page,'working',[first]),firstSet,'Setting another face preserves the first face');
  const secondSet=await samples(page,'working',[second]);
  await clickFace(page,first);await loadPhoto(page,'#36a46a');await setFace(page);
  assert.deepEqual(await samples(page,'working',[second]),secondSet,'Setting the first face again preserves the second face');
  assert.deepEqual(await page.evaluate(()=>window.houseWorkshop.state.stagedFaces),[first,second],'Repeated Set replaces a face without duplicate entries');
  assert.equal(await record(id),null);assert.equal(uploads.length,0);
  await page.screenshot({path:path.join(directory,'selected-face-set.png')});
  const staged=await samples(page,'working',allFaces),saved1=await saveAndExit(page,1);assert.equal(saved1.pendingReview,true);
  const reopened=await openEditor(context,id);const persisted=await samples(reopened,'record',allFaces);
  staged.forEach((points,f)=>points.forEach((p,i)=>p.forEach((v,j)=>assert.ok(Math.abs(v-persisted[f][i][j])<=18,'Saved atlas matches the working texture'))));
  assert.deepEqual(await reopened.evaluate(()=>window.houseWorkshop.state.stagedFaces),[]);
  // Discard multiple local Sets and restore the cached saved atlas without a write.
  const beforeCancel=await record(id),countBeforeCancel=uploads.length;
  await loadPhoto(reopened,'#b83ac0');await setFace(reopened);
  const cancelSelected=await reopened.evaluate(()=>window.houseWorkshop.state.faceId),cancelOther=(await visible(reopened)).find(f=>f!==cancelSelected);
  await clickFace(reopened,cancelOther);await setFace(reopened);
  assert.equal((await record(id)).atlas,beforeCancel.atlas);await reopened.click('#back-to-flytastic');await reopened.waitForURL(base+'/?texture-test-return=1');
  assert.equal(uploads.length,countBeforeCancel);assert.equal((await record(id)).atlas,beforeCancel.atlas);assert.equal((await record(id)).revision,beforeCancel.revision);
  // A stale editor must not overwrite another save, and cancelling must not roll it back.
  const stale=await openEditor(context,id),fresh=await openEditor(context,id);
  await loadPhoto(stale,'#a153b5');await setFace(stale);await loadPhoto(fresh,'#d8b12a');await setFace(fresh);const saved2=await saveAndExit(fresh,2);
  await stale.click('#save');await stale.waitForFunction(()=>document.getElementById('status').dataset.error==='true');assert.match(await stale.locator('#status').textContent(),/Reload/);
  assert.equal(await stale.evaluate(()=>window.houseWorkshop.state.stagedFaces.length),1);await stale.click('#back-to-flytastic');await stale.waitForURL(base+'/?texture-test-return=1');assert.equal((await record(id)).atlas,saved2.atlas);
  // Existing owner approval and comparison continue to work with the new editor.
  const owner=await openEditor(context,id);await unlock(owner);await owner.click('#publish');await owner.waitForFunction(()=>window.houseWorkshop.state.record.finalized);const approved=await record(id);
  const guestContext=await setupContext({viewport:{width:390,height:844},isMobile:true,hasTouch:true,deviceScaleFactor:2}),phone=await openEditor(guestContext,id);
  await loadPhoto(phone,'#b76328');const pinchBefore=await alignment(phone),touch=await guestContext.newCDPSession(phone),photoBox=await phone.locator('#alignment').boundingBox(),y=photoBox.y+photoBox.height/2;
  await touch.send('Input.dispatchTouchEvent',{type:'touchStart',touchPoints:[{x:photoBox.x+90,y,id:1},{x:photoBox.x+190,y,id:2}]});
  await touch.send('Input.dispatchTouchEvent',{type:'touchMove',touchPoints:[{x:photoBox.x+60,y,id:1},{x:photoBox.x+230,y,id:2}]});await touch.send('Input.dispatchTouchEvent',{type:'touchEnd',touchPoints:[]});await touch.detach();
  assert.ok((await alignment(phone)).view.scale>pinchBefore.view.scale);fixed(pinchBefore,await alignment(phone));await setFace(phone);
  for(const [name,size]of [['portrait',{width:390,height:844}],['landscape',{width:844,height:390}],['small',{width:320,height:568}]]){
    await phone.setViewportSize(size);await phone.waitForTimeout(150);if(await phone.locator('#mobile-fullscreen').isVisible())await phone.locator('#mobile-fullscreen [data-dismiss]').click();
    const layout=await phone.evaluate(()=>({overflow:document.documentElement.scrollWidth>innerWidth,actions:document.querySelector('.actions').getBoundingClientRect().toJSON(),photo:document.getElementById('photo-dropzone').getBoundingClientRect().toJSON()}));
    assert.equal(layout.overflow,false);assert.ok(layout.actions.bottom<=size.height+1);assert.ok(layout.photo.height>70);await phone.screenshot({path:path.join(directory,'editor-'+name+'.png')});
  }
  await saveAndExit(phone,3);assert.equal((await fetch(base+'/api/house-textures/'+id+'?slot=rendered').then(r=>r.json())).atlas,approved.atlas,'Save preserves the approved fallback');
  const staleOwner=await owner.evaluate(async()=>{const r=window.houseWorkshop.state.record;return(await fetch(`/api/house-textures/${r.id}/discard`,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({revision:r.revision,baseRevision:r.latest})})).status;});assert.equal(staleOwner,409);
  await owner.click('#reload');await owner.waitForFunction(()=>window.houseWorkshop.state.record.revision===3&&window.houseWorkshop.state.views.modelReady&&!document.getElementById('faces').disabled);
  await owner.click('#inspect-approved');await owner.waitForFunction(()=>window.houseWorkshop.state.record.slot==='rendered'&&!document.getElementById('review-dialog').open);assert.equal(await owner.locator('#set').isDisabled(),true);
  await owner.evaluate(()=>document.getElementById('review-dialog').showModal());await owner.click('#inspect-draft');await owner.waitForFunction(()=>window.houseWorkshop.state.record.slot==='draft'&&!document.getElementById('review-dialog').open);
  await owner.evaluate(()=>document.getElementById('review-dialog').showModal());await owner.click('#discard');await owner.waitForFunction(atlas=>!window.houseWorkshop.state.record.pendingReview&&document.getElementById('atlas-preview').getAttribute('src')===atlas,approved.atlas);
  assert.equal((await record(id)).atlas,approved.atlas);
  for(const upload of uploads){assert.ok(upload.faces.length>=1);assert.equal(upload.image,undefined);assert.equal(upload.handles,undefined);assert.equal(upload.house.mesh,undefined);}
  assert.deepEqual(errors,[]);await writeFile(path.join(directory,'report.json'),JSON.stringify({passed:true,checks:['orange face selection in both panes','face-sized handles','fixed outline during photo navigation','camera projection','Set changes one face locally','multiple Set and replacement','Save commits staged faces and exits','Verwerfen restores cached atlas without writes','stale save protection','approved fallback','owner comparison and discard','mobile layouts and pinch'],errors},null,2));
  console.log('Selected-face Set/save/cancel workflow passed. Artifacts: '+directory);
}finally{await browser?.close();server?.kill();}
