import assert from 'node:assert/strict';
import {chromium} from 'playwright';
import {spawn} from 'node:child_process';
import {mkdir,writeFile} from 'node:fs/promises';
import path from 'node:path';
import {optimizeHouse} from '../lib/house-optimize.mjs';
import {compactHouse} from '../public/house-layout.js';
import {curvedHouse} from './fixtures/curved-house.mjs';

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
const facePoint=(page,id)=>page.evaluate(id=>{
  const s=window.houseWorkshop.state,f=s.house.faces.find(f=>f.id===id),t=s.house.mesh[f.members[0]].points,v=window.houseWorkshop.viewer;
  const p=[0,1,2].map(i=>s.house.origin[i]+t.reduce((sum,p)=>sum+p[i],0)/3),q=Cesium.SceneTransforms.worldToWindowCoordinates(v.scene,new Cesium.Cartesian3(...p)),r=v.canvas.getBoundingClientRect();return {x:r.left+q.x,y:r.top+q.y};
},id);
async function clickFace(page,id,add=false){
  const cameraPose=()=>page.evaluate(()=>{const c=window.houseWorkshop.viewer.camera;return [c.positionWC,c.directionWC,c.upWC].flatMap(p=>[p.x,p.y,p.z]);});
  const beforeCamera=await cameraPose();
  const point=await page.evaluate(id=>{const s=window.houseWorkshop.state,f=s.house.faces.find(f=>f.id===id),t=s.house.mesh[f.members[0]].points,v=window.houseWorkshop.viewer;
    const p=[0,1,2].map(i=>s.house.origin[i]+t.reduce((sum,p)=>sum+p[i],0)/3),q=Cesium.SceneTransforms.worldToWindowCoordinates(v.scene,new Cesium.Cartesian3(...p)),r=v.canvas.getBoundingClientRect();return {x:r.left+q.x,y:r.top+q.y};},id);
  if(add)await page.keyboard.down('Shift');
  try{await page.mouse.click(point.x,point.y);}finally{if(add)await page.keyboard.up('Shift');}
  await page.waitForFunction(id=>window.houseWorkshop.state.faceId===id,id);
  const afterCamera=await cameraPose();beforeCamera.forEach((v,i)=>assert.ok(Math.abs(v-afterCamera[i])<1e-8,'Selecting a face never changes the left camera or zoom'));
  const scaleCheck=await page.evaluate(async()=>{
    const s=window.houseWorkshop.state,c=document.getElementById('alignment'),{projectHouse,projectedFaceFrame}=await import('/house-projection.js'),camera=window.houseWorkshop.viewer.camera,xyz=p=>[p.x,p.y,p.z];
    const projection=projectHouse(s.house,{position:xyz(camera.positionWC).map((v,i)=>v-s.house.origin[i]),direction:xyz(camera.directionWC),up:xyz(camera.upWC)});
    const frame=[[0,0],[1,0],[1,1],[0,1]],scale=window.houseWorkshop.viewer.canvas.clientHeight/(2*Math.tan(camera.frustum.fovy/2)),rect=c.getBoundingClientRect();
    return {actual:s.handles.map(([x,y])=>[x*s.view.scale+s.view.x,y*s.view.scale+s.view.y]),expected:frame.map(([x,y])=>[c.width/2+(x-.5)*projection.bounds[2]*scale*c.width/rect.width,c.height/2+(y-.5)*projection.bounds[3]*scale*c.height/rect.height])};
  });
  if(!add)scaleCheck.expected.forEach((p,i)=>p.forEach((v,j)=>assert.ok(Math.abs(v-scaleCheck.actual[i][j])<1e-6,'Handles frame the entire projected mesh')));
}
async function matchingMeshSize(page,label){
  const sizes=await page.evaluate(()=>{
    const s=window.houseWorkshop.state,v=window.houseWorkshop.viewer,c=document.getElementById('alignment'),r=c.getBoundingClientRect();
    const points=s.house.mesh.flatMap(t=>t.points.map(p=>Cesium.SceneTransforms.worldToWindowCoordinates(v.scene,new Cesium.Cartesian3(...p.map((n,i)=>n+s.house.origin[i])))));
    const left=[Math.max(...points.map(p=>p.x))-Math.min(...points.map(p=>p.x)),Math.max(...points.map(p=>p.y))-Math.min(...points.map(p=>p.y))];
    const handles=s.handles.map(([x,y])=>[(x*s.view.scale+s.view.x)*r.width/c.width,(y*s.view.scale+s.view.y)*r.height/c.height]);
    return {left,right:[handles[1][0]-handles[0][0],handles[3][1]-handles[0][1]]};
  });
  sizes.left.forEach((v,i)=>assert.ok(Math.abs(v-sizes.right[i])<1,`${label}: right mesh dimension ${sizes.right[i]} matches left ${v} CSS pixels`));
}
async function matchingSelectionHandles(page){
  const check=await page.evaluate(async()=>{
    const s=window.houseWorkshop.state,{projectHouse}=await import('/house-projection.js'),{homography,project}=await import('/house-geometry.js'),c=window.houseWorkshop.viewer.camera,xyz=p=>[p.x,p.y,p.z];
    const p=projectHouse(s.house,{position:xyz(c.positionWC).map((v,i)=>v-s.house.origin[i]),direction:xyz(c.directionWC),up:xyz(c.upWC)});
    const points=s.house.faces.filter(f=>s.selectedFaces.includes(f.id)).flatMap(f=>f.members.flatMap(i=>p.triangles[i]));
    if(!points.length)return {actual:s.selectionHandles,expected:[]};
    const xs=points.map(p=>p[0]),ys=points.map(p=>p[1]),x0=Math.min(...xs),x1=Math.max(...xs),y0=Math.min(...ys),y1=Math.max(...ys),h=homography([[0,0],[1,0],[1,1],[0,1]],s.handles);
    return {actual:s.selectionHandles,expected:[[x0,y0],[x1,y0],[x1,y1],[x0,y1]].map(p=>project(h,p))};
  });
  assert.equal(check.actual.length,check.expected.length);
  check.expected.forEach((p,i)=>p.forEach((v,k)=>assert.ok(Math.abs(v-check.actual[i][k])<1e-6,'Displayed handles surround the selection at its existing scale')));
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
  const s=window.houseWorkshop.state,{faceToAtlas}=await import('/house-geometry.js');if(which==='opening'&&!s.openingTexture)return ids.map(()=>Array.from({length:3},()=>[0,0,0,0]));let canvas=s.workingTexture;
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
  assert.deepEqual(await page.locator('.actions').locator('button,a').allTextContents(),['Kamera','Datei','Hausfotos','Set texture','From face','Set color','Pick','Speichern','Verwerfen']);
  assert.equal(await page.locator('#set').isDisabled(),true);assert.equal(await page.locator('#save').isDisabled(),true);
  assert.equal(await page.evaluate(()=>window.houseWorkshop.state.views.selectedFace),initial.face);
  await loadPhoto(page);assert.equal(await page.locator('#save').isDisabled(),true,'A photo alone is not saved until Set');
  await matchingMeshSize(page,'Initial view');
  await matchingSelectionHandles(page);
  const initialAlignment=await alignment(page);
  await page.click('#select-all');
  await matchingSelectionHandles(page);
  assert.deepEqual(await page.evaluate(()=>window.houseWorkshop.state.selectedFaces),await visible(page),'Select all uses the camera-facing threshold');
  assert.ok((await visible(page)).length<allFaces.length,'Backfaces are excluded');
  assert.deepEqual(await alignment(page),initialAlignment,'Selection keeps the full-mesh handles');
  await page.click('#deselect-all');assert.deepEqual(await page.evaluate(()=>window.houseWorkshop.state.selectedFaces),[]);
  await matchingSelectionHandles(page);
  assert.equal(await page.locator('#set').isDisabled(),true,'An empty selection cannot be Set');
  assert.deepEqual(await alignment(page),initialAlignment);
  await clickFace(page,initial.face);
  const frameTest=await page.evaluate(async()=>{const s=window.houseWorkshop.state,{projectedFaceFrame}=await import('/house-projection.js');const camera=window.houseWorkshop.viewer.camera,xyz=p=>[p.x,p.y,p.z],{projectHouse}=await import('/house-projection.js');
    const projection=projectHouse(s.house,{position:xyz(camera.positionWC).map((v,i)=>v-s.house.origin[i]),direction:xyz(camera.directionWC),up:xyz(camera.upWC)}),face=s.house.faces.find(f=>f.id===s.faceId),frame=projectedFaceFrame(s.house,face,projection);
    return {frame,handles:s.handles};});assert.equal(frameTest.frame.length,4);assert.equal(frameTest.handles.length,4);
  const beforePan=await alignment(page),box=await page.locator('#alignment').boundingBox();
  await page.mouse.move(box.x+box.width/2,box.y+box.height/2);await page.mouse.down();await page.mouse.move(box.x+box.width/2+35,box.y+box.height/2-20,{steps:5});await page.mouse.up();fixed(beforePan,await alignment(page));
  const beforeZoom=await alignment(page);await page.mouse.wheel(0,-70);await page.waitForFunction(s=>window.houseWorkshop.state.view.scale>s,beforeZoom.view.scale);fixed(beforeZoom,await alignment(page));
  const beforeOrbit=await alignment(page),outlineBefore=await page.locator('#alignment').screenshot();
  await page.evaluate(()=>window.houseWorkshop.viewer.camera.rotateRight(.1));await page.waitForTimeout(150);
  const afterOrbit=await alignment(page);
  assert.deepEqual(afterOrbit.view,beforeOrbit.view,'Camera orbit preserves the photo pan and zoom');
  await matchingMeshSize(page,'Camera orbit');
  await page.evaluate(()=>window.houseWorkshop.viewer.camera.zoomIn(3));await page.waitForTimeout(150);
  await matchingMeshSize(page,'Camera zoom');
  await page.focus('#view-divider');await page.keyboard.press('ArrowRight');await page.waitForTimeout(150);
  await matchingMeshSize(page,'Unequal panes');
  await page.keyboard.press('Home');await page.waitForTimeout(150);await matchingMeshSize(page,'Restored panes');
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
  const multi=await openEditor(context,id);await loadPhoto(multi,'#c77235');
  const firstMulti=await multi.evaluate(()=>window.houseWorkshop.state.faceId),secondMulti=(await visible(multi)).find(f=>f!==firstMulti);
  const beforeAdd=await alignment(multi);await clickFace(multi,secondMulti,true);
  assert.deepEqual(await multi.evaluate(()=>window.houseWorkshop.state.selectedFaces),[firstMulti,secondMulti],'Shift-click adds a face');
  assert.deepEqual(await alignment(multi),beforeAdd,'Adding a face preserves the shared transform');
  const untouched=allFaces.filter(f=>![firstMulti,secondMulti].includes(f)),beforeMulti=await samples(multi,'opening',untouched);
  await setFace(multi);assert.deepEqual(await multi.evaluate(()=>window.houseWorkshop.state.stagedFaces),[firstMulti,secondMulti]);
  assert.deepEqual(await samples(multi,'working',untouched),beforeMulti,'Multi-face Set preserves unselected pixels');
  await multi.click('#select-all');await setFace(multi);
  assert.deepEqual([...await multi.evaluate(()=>window.houseWorkshop.state.stagedFaces)].sort(),[...await visible(multi)].sort());
  await multi.screenshot({path:path.join(directory,'multi-face-set.png')});
  const multiSaves=uploads.length;await multi.click('#back-to-flytastic');await multi.waitForURL(base+'/?texture-test-return=1');assert.equal(uploads.length,multiSaves);
  const curved=curvedHouse(),curvedLayout=compactHouse(await optimizeHouse(curved,{budgetMs:0}));
  const curvedCheck=await owner.evaluate(async({triangles,layout})=>{
    const {expandHouse}=await import('/house-layout.js'),{bakeAtlas}=await import('/house-atlas.js');
    const {projectHouse,projectedEdits,facingFaces}=await import('/house-projection.js');
    const house=expandHouse(layout,triangles),projection=projectHouse(house,{position:[30,30,20],direction:[-42,-30,-20],up:[1,0,0]});
    const base=await bakeAtlas(house,{}),photo=document.createElement('canvas');photo.width=photo.height=512;const pc=photo.getContext('2d');pc.fillStyle='rgb(20,160,210)';pc.fillRect(0,0,512,512);
    const candidate=facingFaces(house,projection).find(f=>f.members.length===2),edits=projectedEdits(house,projection,[[0,0],[512,0],[512,512],[0,512]],photo.toDataURL(),512,[candidate.id]);
    const sample=(canvas,face)=>{const t=face.atlasTriangles[0],p=t[0].map((_,k)=>Math.floor(t.reduce((sum,p)=>sum+p[k],0)/3));return [...canvas.getContext('2d').getImageData(...p,1,1).data];};
    const originals=house.faces.map(f=>sample(base,f));
    const edited=await bakeAtlas(house,edits,undefined,base);
    const selected=sample(edited,candidate),others=house.faces.every((f,i)=>f.id===candidate.id||JSON.stringify(sample(edited,f))===JSON.stringify(originals[i]));
    const chart=house.uvCharts[candidate.members[0]],chartFaces=house.faces.filter(f=>f.members.some(i=>house.uvCharts[i]===chart)).length;
    return {selected,others,chartFaces,faces:house.faces.length,charts:new Set(house.uvCharts).size};
  },{triangles:curved,layout:curvedLayout});
  assert.deepEqual(curvedCheck.selected,[20,160,210,255],'Photo projection reaches a curved surface in the shared chart');
  assert.equal(curvedCheck.others,true,'Setting a face preserves every other face, including neighbours sharing its chart');
  assert.ok(curvedCheck.chartFaces>1);assert.ok(curvedCheck.faces>800);assert.ok(curvedCheck.charts<20);
  console.log('Curved building check passed: '+JSON.stringify(curvedCheck));
  const brush=await openEditor(context,id);await loadPhoto(brush);
  const brushIds=(await visible(brush)).slice(0,2),brushPoints=await Promise.all(brushIds.map(id=>facePoint(brush,id)));
  const radiusCase=await brush.evaluate(async([a,b])=>{
    const {pickFace,sub}=await import('/house-geometry.js'),s=window.houseWorkshop.state,v=window.houseWorkshop.viewer,r=v.canvas.getBoundingClientRect();
    const pick=p=>{const ray=v.camera.getPickRay(new Cesium.Cartesian2(p.x-r.left,p.y-r.top));return pickFace(s.house,sub([ray.origin.x,ray.origin.y,ray.origin.z],s.house.origin),[ray.direction.x,ray.direction.y,ray.direction.z]);};
    const length=Math.hypot(b.x-a.x,b.y-a.y),step=1/length,point=t=>({x:a.x+(b.x-a.x)*t,y:a.y+(b.y-a.y)*t});
    let previous=pick(a);
    for(let t=step;t<1;t+=step){const current=pick(point(t));if(current&&previous&&current!==previous){const center=point(Math.max(0,t-8/length)),near=point(Math.min(1,t+5/length)),centerFace=pick(center),nearFace=pick(near);if(centerFace&&nearFace&&centerFace!==nearFace)return {center,centerFace,nearFace};}previous=current;}
  },brushPoints);
  assert.ok(radiusCase,'Find two visible faces within the brush radius');await brush.click('#deselect-all');
  await brush.mouse.move(radiusCase.center.x,radiusCase.center.y);await brush.keyboard.down('Shift');
  assert.equal(await brush.locator('#selection-brush').isVisible(),true,'Shift shows the circular brush');
  assert.equal(Math.round((await brush.locator('#selection-brush').boundingBox()).width),40,'The ring shows the 20 CSS-pixel radius');
  await brush.mouse.down();await brush.mouse.up();await brush.keyboard.up('Shift');
  let radiusSelected=await brush.evaluate(()=>window.houseWorkshop.state.selectedFaces);
  assert.ok(radiusSelected.includes(radiusCase.centerFace)&&radiusSelected.includes(radiusCase.nearFace),'Radius selects a neighbouring face without moving the pointer onto it');
  assert.equal(await brush.locator('#selection-brush').isVisible(),false,'Releasing Shift hides the ring');
  await brush.keyboard.down('Shift');await brush.mouse.down();await brush.mouse.up();await brush.keyboard.up('Shift');
  radiusSelected=await brush.evaluate(()=>window.houseWorkshop.state.selectedFaces);
  assert.ok(!radiusSelected.includes(radiusCase.centerFace)&&!radiusSelected.includes(radiusCase.nearFace),'Radius deselection uses the first face state');
  if(await brush.locator('#deselect-all').isEnabled())await brush.click('#deselect-all');
  await brush.mouse.click(brushPoints[0].x,brushPoints[0].y);
  assert.deepEqual(await brush.evaluate(()=>window.houseWorkshop.state.selectedFaces),[brushIds[0]]);
  const beforeToggle=await alignment(brush);
  await brush.mouse.click(brushPoints[0].x,brushPoints[0].y);
  assert.deepEqual(await brush.evaluate(()=>window.houseWorkshop.state.selectedFaces),[],'Clicking a selected face deselects it');
  assert.deepEqual(await alignment(brush),beforeToggle,'Deselecting a face keeps alignment');
  const brushPose=()=>brush.evaluate(()=>{const c=window.houseWorkshop.viewer.camera;return [c.positionWC,c.directionWC,c.upWC].flatMap(p=>[p.x,p.y,p.z]);});
  const beforeBrushPose=await brushPose(),beforeBrush=await alignment(brush);
  async function stroke(){
    await brush.keyboard.down('Shift');await brush.mouse.move(brushPoints[0].x,brushPoints[0].y);await brush.mouse.down();
    assert.equal(await brush.evaluate(()=>window.houseWorkshop.viewer.scene.screenSpaceCameraController.enableInputs),false,'Brushing disables camera controls');
    for(const p of [brushPoints[1],brushPoints[0],brushPoints[1]])await brush.mouse.move(p.x,p.y,{steps:5});
    await brush.mouse.up();await brush.keyboard.up('Shift');
    assert.equal(await brush.evaluate(()=>window.houseWorkshop.viewer.scene.screenSpaceCameraController.enableInputs),true,'Finishing a brush restores camera controls');
  }
  await stroke();
  await matchingSelectionHandles(brush);
  let brushed=await brush.evaluate(()=>window.houseWorkshop.state.selectedFaces);
  assert.ok(brushIds.every(id=>brushed.includes(id)),'An unselected first face paints selection, including on revisits');
  assert.deepEqual(await alignment(brush),beforeBrush);
  const unchangedBrushCamera=async()=>{const after=await brushPose();beforeBrushPose.forEach((v,i)=>assert.ok(Math.abs(v-after[i])<1e-8,'Selection brushing never moves the camera'));};
  await unchangedBrushCamera();
  await brush.mouse.click(brushPoints[0].x,brushPoints[0].y);
  brushed=await brush.evaluate(()=>window.houseWorkshop.state.selectedFaces);
  assert.ok(!brushed.includes(brushIds[0])&&brushed.includes(brushIds[1]),'Toggling one face off preserves the rest of the selection');
  await brush.keyboard.down('Shift');await brush.mouse.click(brushPoints[0].x,brushPoints[0].y);await brush.keyboard.up('Shift');
  assert.ok((await brush.evaluate(()=>window.houseWorkshop.state.selectedFaces)).includes(brushIds[0]),'Shift-click adds an unselected face without a second toggle on release');
  await stroke();brushed=await brush.evaluate(()=>window.houseWorkshop.state.selectedFaces);
  assert.ok(brushIds.every(id=>!brushed.includes(id)),'A selected first face paints deselection, including on revisits');
  assert.deepEqual(await alignment(brush),beforeBrush);await unchangedBrushCamera();
  await matchingSelectionHandles(brush);
  await brush.keyboard.down('Shift');await brush.mouse.click(brushPoints[0].x,brushPoints[0].y);await brush.keyboard.up('Shift');
  await matchingSelectionHandles(brush);
  const handlePositions=()=>brush.evaluate(()=>{
    const s=window.houseWorkshop.state,c=document.getElementById('alignment'),r=c.getBoundingClientRect();
    return s.selectionHandles.map(([x,y])=>({x:r.left+(x*s.view.scale+s.view.x)*r.width/c.width,y:r.top+(y*s.view.scale+s.view.y)*r.height/c.height}));
  });
  const beforeHandleDrag=await handlePositions();await brush.mouse.move(beforeHandleDrag[0].x,beforeHandleDrag[0].y);await brush.mouse.down();
  await brush.mouse.move(beforeHandleDrag[0].x+8,beforeHandleDrag[0].y+3,{steps:4});await brush.mouse.up();
  const afterHandleDrag=await handlePositions();
  assert.ok(Math.abs(afterHandleDrag[0].x-beforeHandleDrag[0].x-8)<1);assert.ok(Math.abs(afterHandleDrag[0].y-beforeHandleDrag[0].y-3)<1);
  for(let i=1;i<4;i++){assert.ok(Math.abs(afterHandleDrag[i].x-beforeHandleDrag[i].x)<1);assert.ok(Math.abs(afterHandleDrag[i].y-beforeHandleDrag[i].y)<1);}
  await matchingSelectionHandles(brush);await unchangedBrushCamera();
  await brush.screenshot({path:path.join(directory,'selection-brush.png')});await brush.close();
  for(const upload of uploads){assert.ok(upload.faces.length>=1);assert.equal(upload.image,undefined);assert.equal(upload.handles,undefined);assert.equal(upload.house.mesh,undefined);}
  assert.deepEqual(errors,[]);await writeFile(path.join(directory,'report.json'),JSON.stringify({passed:true,checks:['orange face selection in both panes','face-sized handles','fixed outline during photo navigation','camera projection','Set changes one face locally','multiple Set and replacement','Save commits staged faces and exits','Verwerfen restores cached atlas without writes','stale save protection','approved fallback','owner comparison and discard','mobile layouts and pinch'],errors},null,2));
  console.log('Selected-face Set/save/cancel workflow passed. Artifacts: '+directory);
}finally{await browser?.close();server?.kill();}
