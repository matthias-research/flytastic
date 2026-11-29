import assert from 'node:assert/strict';
import {chromium} from 'playwright';
import {spawn} from 'node:child_process';
import {mkdir,writeFile} from 'node:fs/promises';
import path from 'node:path';
import {wgsToSwiss} from '../public/swiss-coordinates.js';
import {cameraHash} from '../public/camera-state.js';

const port=process.env.TEST_PORT||'3042',base=`http://127.0.0.1:${port}`,dir=path.resolve(`.local/house-test-${Date.now()}`);
await mkdir(dir,{recursive:true});
let server,browser,logs='';
async function start(){server=spawn(process.execPath,['server.mjs'],{env:{...process.env,PORT:port,FLYTASTIC_TEXTURES:dir},windowsHide:true,stdio:['ignore','pipe','pipe']});server.stdout.on('data',b=>logs+=b);server.stderr.on('data',b=>logs+=b);for(let i=0;i<60;i++){try{if((await fetch(`${base}/api/models`)).ok)return;}catch{}await new Promise(r=>setTimeout(r,100));}throw Error(logs);}
try {
  await start();browser=await chromium.launch({channel:'chrome',headless:true});const context=await browser.newContext({viewport:{width:1500,height:1000}}),page=await context.newPage(),errors=[],dialogs=[];
  context.on('dialog',dialog=>{dialogs.push(`${dialog.type()}: ${dialog.message()}`);void dialog.dismiss();});
  page.on('pageerror',e=>errors.push(e.message));page.on('console',m=>{if(m.type()==='error')console.log(m.text().slice(0,300));});
  await page.goto(`${base}/house-editor.html?demo=1`);await page.waitForFunction(()=>window.houseWorkshop,{timeout:60000});
  assert.equal(await page.locator('#faces option').count(),6);
  const frozenLayout=await page.evaluate(()=>window.houseWorkshop.state.house);assert.equal(frozenLayout.version,3);
  await page.reload();await page.waitForFunction(()=>window.houseWorkshop,null,{timeout:60000});assert.deepEqual(await page.evaluate(()=>window.houseWorkshop.state.house),frozenLayout,'A second edit reuses the persisted layout without repacking');
  const unsavedPreparation=await page.evaluate(async()=>{
    const h=window.houseWorkshop.state.house,source={tile:{url:'https://3d.geo.admin.ch/ch.swisstopo.swissbuildings3d.3d/v1/20260520/demo.b3dm',frame:[1,0,0,0,0,1,0,0,0,0,1,0,0,0,0,1],upAxis:'Z'},part:0,feature:77};
    const triangles=h.mesh.map(t=>({...t,points:t.points.map(p=>p.map((v,i)=>v+h.origin[i]))}));
    const send=()=>fetch('/api/house-textures/prepare',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({source,triangles})}).then(async r=>{if(!r.ok)throw Error(await r.text());return r.json();});
    const results=await Promise.all([send(),send()]);return {source,results};
  });
  assert.deepEqual(unsavedPreparation.results[0].house,unsavedPreparation.results[1].house,'Concurrent editors receive exactly the same initial layout');
  assert.ok(unsavedPreparation.results.some(r=>r.cached),'Concurrent preparation is deduplicated');
  const camerasMatch=()=>{const w=window.houseWorkshop,C=window.Cesium;return C.Cartesian3.distance(w.viewer.camera.positionWC,w.landscape.camera.positionWC)<1e-4&&C.Cartesian3.distance(w.viewer.camera.directionWC,w.landscape.camera.directionWC)<1e-8;};
  await page.waitForFunction(camerasMatch);
  await page.evaluate(()=>{const c=window.houseWorkshop.viewer.camera;c.rotateRight(.35);c.zoomIn(3);});await page.waitForFunction(camerasMatch);
  await page.uncheck('#link-cameras');
  const fixedLandscape=await page.evaluate(()=>{const p=window.houseWorkshop.landscape.camera.positionWC;return [p.x,p.y,p.z];});
  await page.evaluate(()=>window.houseWorkshop.viewer.camera.rotateRight(.3));await page.waitForTimeout(200);
  const unlinkedLandscape=await page.evaluate(()=>{const p=window.houseWorkshop.landscape.camera.positionWC;return [p.x,p.y,p.z];});
  assert.ok(Math.hypot(...unlinkedLandscape.map((v,i)=>v-fixedLandscape[i]))<1e-6,'Unlinked landscape stays fixed');
  await page.click('#match-views');await page.waitForFunction(camerasMatch);await page.check('#link-cameras');
  await page.locator('#landscape-view canvas').hover();await page.mouse.wheel(0,150);await page.waitForTimeout(200);await page.waitForFunction(camerasMatch);
  assert.equal(await page.evaluate(()=>window.houseWorkshop.state.views.active),'landscape','Landscape gestures drive the linked views');
  await page.locator('#view-divider').focus();await page.locator('#view-divider').press('ArrowUp');assert.equal(await page.locator('#view-divider').getAttribute('aria-valuenow'),'45');
  await page.click('#reset-view');await page.waitForFunction(camerasMatch);
  assert.equal(await page.evaluate(()=>window.houseWorkshop.state.views.error),'');
  const atlasOrientation=await page.evaluate(async()=>{
    const {bakeAtlas}=await import('/house-atlas.js'),{faceToAtlas}=await import('/house-geometry.js');
    const image=document.createElement('canvas');image.width=image.height=100;const ctx=image.getContext('2d');ctx.fillStyle='#ff0000';ctx.fillRect(0,0,100,50);ctx.fillStyle='#0000ff';ctx.fillRect(0,50,100,50);
    const results=[];
    for(const rotation of [0,90]) {
      const f={id:'test',width:200,height:100,rect:{x:20,y:20,w:rotation?100:200,h:rotation?200:100,rotation},color:[.5,.5,.5],points:[[[0,0],[200,0],[200,100]],[[0,0],[200,100],[0,100]]]};
      const atlas=await bakeAtlas({faces:[f]},{test:{image:image.toDataURL(),handles:[[0,0],[99,0],[99,99],[0,99]]}}),out=atlas.getContext('2d');
      results.push([[100,10],[100,90]].map(p=>{const q=faceToAtlas(f,p);return [...out.getImageData(Math.floor(q[0]),Math.floor(q[1]),1,1).data];}));
    }return results;
  });
  for(const [top,bottom] of atlasOrientation){assert.ok(top[0]>240&&top[2]<10,'Photo top remains at wall top');assert.ok(bottom[2]>240&&bottom[0]<10,'Photo bottom remains at wall bottom');}
  await page.locator('summary').filter({hasText:'Account and collaboration'}).click();await page.fill('#name','Owner');await page.fill('#password','test-password-123');await page.click('button[value=register]');await page.waitForFunction(()=>window.houseWorkshop.state.user?.role==='owner');
  const initialAtlas=await page.locator('#atlas-preview').getAttribute('src');
  const firstFace=await page.evaluate(()=>window.houseWorkshop.state.faceId),other=await page.evaluate(()=>window.houseWorkshop.state.house.faces.find(f=>f.id!==window.houseWorkshop.state.faceId).id);
  const outlineState=()=>{const w=window.houseWorkshop,C=window.Cesium,edges=w.viewer.entities.values;return {count:edges.length,landscape:w.landscape.entities.values.length,bold:edges.every(e=>e.polyline.width.getValue()===6),hidden:edges.every(e=>Boolean(e.polyline.depthFailMaterial)),yellow:edges.every(e=>C.Color.equals(e.polyline.material.color.getValue(),C.Color.YELLOW))};};
  assert.deepEqual(await page.evaluate(outlineState),{count:5,landscape:5,bold:true,hidden:true,yellow:true},'Selected gable has a visible outline, including when occluded');
  const photo=await page.evaluate(()=>{const c=document.createElement('canvas');c.width=600;c.height=500;const x=c.getContext('2d');x.fillStyle='#ca451e';x.fillRect(0,0,600,500);x.fillStyle='#fff';x.fillRect(80,60,150,180);x.fillStyle='#154a9b';x.fillRect(360,260,160,180);return c.toDataURL('image/png').split(',')[1];});
  await page.setInputFiles('#photo',{name:'facade.png',mimeType:'image/png',buffer:Buffer.from(photo,'base64')});await page.waitForFunction(()=>window.houseWorkshop.state.handles);
  const originalHandles=await page.evaluate(()=>window.houseWorkshop.state.handles);
  const invalidDrop=await page.evaluateHandle(()=>{const data=new DataTransfer();data.items.add(new File(['not an image'],'notes.txt',{type:'text/plain'}));return data;});
  await page.dispatchEvent('#alignment','drop',{dataTransfer:invalidDrop});await invalidDrop.dispose();
  await page.waitForFunction(()=>document.getElementById('status').dataset.error==='true');assert.match(await page.locator('#status').textContent(),/JPEG, PNG, or WebP/);
  assert.deepEqual(await page.evaluate(()=>window.houseWorkshop.state.handles),originalHandles,'Rejected drops preserve the existing photo alignment');
  // Exercise an actual perspective edit through the accessible coordinate controls.
  await page.selectOption('#handle','1');await page.fill('#handle-y','120');await page.locator('#handle-y').press('Tab');
  const firstAlignment=await page.evaluate(()=>window.houseWorkshop.state.handles);
  await page.selectOption('#faces',other);
  assert.equal(await page.locator('#photo-dropzone').evaluate(e=>e.classList.contains('has-photo')),true,'Switching faces keeps the photo loaded');
  await page.fill('#handle-y','145');await page.locator('#handle-y').press('Tab');const secondAlignment=await page.evaluate(()=>window.houseWorkshop.state.handles);
  await page.selectOption('#faces',firstFace);assert.deepEqual(await page.evaluate(()=>window.houseWorkshop.state.handles),firstAlignment,'Switching back restores the first working alignment');
  assert.equal(await page.locator('#atlas-preview').getAttribute('src'),initialAtlas,'Photo loading, point adjustments, and face switching do not change the texture');
  assert.equal(await page.evaluate(()=>window.houseWorkshop.state.record),null,'There is no draft until Save is pressed');
  assert.equal(dialogs.length,0,'Free alignment and face selection never display warnings');
  await page.click('#save');
  await page.waitForFunction(()=>window.houseWorkshop.state.record?.revision===1,{timeout:60000});
  await page.waitForFunction(()=>!document.getElementById('save').disabled);
  assert.notEqual(await page.locator('#atlas-preview').getAttribute('src'),initialAtlas,'Save applies the texture');
  assert.deepEqual(await page.evaluate(()=>Object.keys(window.houseWorkshop.state.record.edits)),[firstFace],'Saving one face does not commit other working alignments');
  await page.click('#publish');await page.waitForFunction(()=>window.houseWorkshop.state.record.published===1);
  const saved=await page.evaluate(()=>({id:window.houseWorkshop.state.id,face:window.houseWorkshop.state.faceId,edits:window.houseWorkshop.state.record.edits,atlas:window.houseWorkshop.state.record.atlas}));
  await page.selectOption('#faces',other);assert.deepEqual(await page.evaluate(()=>window.houseWorkshop.state.handles),secondAlignment,'Saving a face preserves working alignment on another face');
  const savedAtlas=await page.locator('#atlas-preview').getAttribute('src');
  const photoDrop=await page.evaluateHandle(body=>{const data=new DataTransfer();data.items.add(new File([Uint8Array.from(atob(body),c=>c.charCodeAt(0))],'second.png',{type:'image/png'}));return data;},photo);
  await page.dispatchEvent('#alignment','dragenter',{dataTransfer:photoDrop});assert.equal(await page.locator('#photo-dropzone').evaluate(e=>e.classList.contains('drop-active')),true,'Photo target highlights while dragging');
  await page.dispatchEvent('#alignment','drop',{dataTransfer:photoDrop});await photoDrop.dispose();
  assert.equal(await page.locator('#photo-dropzone').evaluate(e=>e.classList.contains('drop-active')),false);
  await page.waitForFunction(()=>!document.getElementById('save').disabled);assert.equal(await page.locator('#atlas-preview').getAttribute('src'),savedAtlas,'Replacing the photo also leaves saved textures unchanged');
  await page.click('#save');await page.waitForFunction(()=>window.houseWorkshop.state.record?.revision===2);
  assert.deepEqual(await page.evaluate(face=>window.houseWorkshop.state.record.edits[face],saved.face),saved.edits[saved.face],'First face retained');
  // Stale concurrent saves must fail without losing either saved face.
  const stale=await page.evaluate(async()=>{const s=window.houseWorkshop.state;return (await fetch(`/api/house-textures/${s.id}/publish`,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({revision:1,baseRevision:1})})).status;});assert.equal(stale,409);
  const staleSave=await page.evaluate(async()=>{
    const s=window.houseWorkshop.state,r=s.record;
    return (await fetch(`/api/house-textures/${s.id}/save`,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({source:r.source,house:r.house,baseRevision:1})})).status;
  });assert.equal(staleSave,409,'A stale face save is rejected before any images or records are changed');
  await page.click('#publish');await page.waitForFunction(()=>window.houseWorkshop.state.record.published===2);
  await page.screenshot({path:path.join(dir,'editor.png')});
  // Second contributor can draft, but cannot publish.
  const contributor=await browser.newContext(),cp=await contributor.newPage();await cp.goto(`${base}/house-editor.html?id=${saved.id}`);await cp.waitForFunction(()=>window.houseWorkshop);
  await cp.locator('summary').filter({hasText:'Account and collaboration'}).click();await cp.fill('#name','Contributor');await cp.fill('#password','test-password-456');await cp.click('button[value=register]');await cp.waitForFunction(()=>window.houseWorkshop.state.user?.role==='contributor');
  assert.equal(await cp.locator('#publish').isDisabled(),true);
  const forbidden=await cp.evaluate(async()=>{const s=window.houseWorkshop.state;return (await fetch(`/api/house-textures/${s.id}/publish`,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({revision:1,baseRevision:2})})).status;});assert.equal(forbidden,403);
  await cp.setInputFiles('#photo',{name:'contribution.png',mimeType:'image/png',buffer:Buffer.from(photo,'base64')});await cp.waitForFunction(()=>window.houseWorkshop.state.handles);await cp.click('#save');await cp.waitForFunction(()=>window.houseWorkshop.state.record?.revision===3);
  assert.equal((await (await fetch(`${base}/api/house-textures`)).json())[0].revision,2,'Draft stays unpublished');
  await page.click('#reload');await page.waitForFunction(()=>window.houseWorkshop.state.record.revision===3);
  await page.click('#publish');await page.waitForFunction(()=>window.houseWorkshop.state.record.published===3);
  await page.locator('summary').filter({hasText:'History and rollback'}).click();await page.click('#history-load');await page.locator('#history li').filter({hasText:'Revision 1 ·'}).getByRole('button',{name:'Publish / roll back'}).click();await page.waitForFunction(()=>window.houseWorkshop.state.record.published===1);
  // A saved legacy layout is upgraded only explicitly, preserving originals and publication.
  const legacyId=await page.evaluate(async photo=>{
    const {prepareHouse,frameCorners}=await import('/house-geometry.js'),{bakeAtlas}=await import('/house-atlas.js');
    const s=window.houseWorkshop.state,source=structuredClone(s.record.source),triangles=s.house.mesh.map(t=>({...t,points:t.points.map(p=>p.map((v,i)=>v+s.house.origin[i]))}));
    const house=prepareHouse([...triangles,...triangles]);house.version=1;source.feature=1;
    const face=house.faces[0],handles=frameCorners(face).map(([x,y])=>[72+x/face.width*456,60+y/face.height*380]),image=`data:image/png;base64,${photo}`,atlas=await bakeAtlas(house,{[face.id]:{image,handles}});
    const key=JSON.stringify([source.tile.url,source.tile.frame,source.part,source.feature]);const id=[...new Uint8Array(await crypto.subtle.digest('SHA-256',new TextEncoder().encode(key)))].map(v=>v.toString(16).padStart(2,'0')).join('');
    const response=await fetch(`/api/house-textures/${id}/save`,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({house,source,face:face.id,handles,image,atlas:atlas.toDataURL('image/jpeg',.92),baseRevision:0})});
    if(!response.ok)throw Error(await response.text());return id;
  },photo);
  const legacy=await context.newPage();await legacy.goto(`${base}/house-editor.html?id=${legacyId}`);await legacy.waitForFunction(()=>window.houseWorkshop);
  assert.equal(await legacy.evaluate(()=>window.houseWorkshop.state.house.faces.every(f=>f.boundary.length===0)),true,'Fixture reproduces missing outlines in old duplicate geometry');
  assert.ok(await legacy.evaluate(()=>window.houseWorkshop.viewer.entities.values.length)>0,'Legacy faces receive a recovered selection outline');
  await legacy.click('#publish');await legacy.waitForFunction(()=>window.houseWorkshop.state.record.published===1);
  const legacyImage=await legacy.evaluate(()=>Object.values(window.houseWorkshop.state.record.edits)[0].image);
  await legacy.click('#upgrade-uvs');await legacy.waitForFunction(()=>window.houseWorkshop.state.record.revision===2);
  assert.equal(await legacy.evaluate(()=>window.houseWorkshop.state.house.version),3);assert.equal(await legacy.evaluate(()=>window.houseWorkshop.state.record.published),1,'UV upgrade leaves publication intact');
  assert.equal(await legacy.evaluate(()=>Object.values(window.houseWorkshop.state.record.edits)[0].image),legacyImage,'Original image retained by upgrade');
  assert.equal(await legacy.locator('#upgrade-uvs').isVisible(),false);await legacy.close();
  await contributor.close();
  // Cold restart proves that accounts, geometry, original images, and atlas are on disk.
  await new Promise(resolve=>{server.once('exit',resolve);server.kill();});await start();
  await page.fill('#handle-x','90');await page.locator('#handle-x').press('Tab');
  await page.goto(`${base}/house-editor.html?id=${saved.id}`);await page.waitForFunction(()=>window.houseWorkshop);
  assert.equal(dialogs.length,0,'Navigating away with a working alignment needs no confirmation');
  const coldPrepared=await page.evaluate(async source=>{const r=await fetch('/api/house-textures/prepare',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({source,triangles:[]})});if(!r.ok)throw Error(await r.text());return r.json();},unsavedPreparation.source);
  assert.equal(coldPrepared.cached,true);assert.deepEqual(coldPrepared.house,unsavedPreparation.results[0].house,'A layout persists across restart before any photograph is saved');
  assert.equal(await page.evaluate(()=>window.houseWorkshop.state.record.revision),1,'Anonymous reload uses rolled-back publication');
  assert.deepEqual(await page.evaluate(()=>window.houseWorkshop.state.record.edits),saved.edits);
  assert.equal((await fetch(base+saved.atlas)).status,200);
  await page.selectOption('#faces',saved.face);await page.waitForFunction(()=>window.houseWorkshop.state.handles);
  if(process.env.LIVE_HOUSES==='1') {
    const [east,north]=wgsToSwiss(8.541347,47.373),pose={eye:[east/1000,.62,-north/1000],yaw:155*Math.PI/180,pitch:-.35,roll:0,speed:180,destination:'interlaken'};
    await page.goto(`${base}/?model=swisstopo&detail=1${cameraHash(pose)}`);
    await page.waitForFunction(()=>window.flytastic?.ready&&window.flytastic.nearDetail?.houses>0,null,{timeout:180000});
    console.log('Live houses loaded. Picking a building…');
    let editor;page.on('popup',p=>editor=p);await page.click('#edit-house');
    for(let y=320;y<900&&!editor;y+=50)for(let x=560;x<1450&&!editor;x+=60){await page.mouse.click(x,y);await page.waitForTimeout(25);}
    assert.ok(editor,'A live building can be selected');editor.on('pageerror',e=>errors.push(e.message));
    await editor.waitForFunction(()=>window.houseWorkshop,null,{timeout:90000});
    await editor.waitForFunction(camerasMatch);
    const initialSide=await editor.evaluate(()=>{
      const source=JSON.parse(decodeURIComponent(location.hash.slice(1))),w=window.houseWorkshop,C=window.Cesium,center=C.Matrix4.getTranslation(w.viewer.camera.transform,new C.Cartesian3());
      const from=C.Cartesian3.normalize(C.Cartesian3.subtract(new C.Cartesian3(...source.view.position),center,new C.Cartesian3()),new C.Cartesian3());
      const to=C.Cartesian3.normalize(C.Cartesian3.subtract(w.viewer.camera.positionWC,center,new C.Cartesian3()),new C.Cartesian3());return C.Cartesian3.dot(from,to);
    });assert.ok(initialSide>.999999,`Editor opens on the same side as the landscape selection (direction agreement ${initialSide})`);
    await editor.waitForFunction(()=>window.houseWorkshop.state.views.detail?.houses>0,null,{timeout:90000});
    assert.equal(await editor.evaluate(()=>window.houseWorkshop.state.views.error),'');
    assert.equal(await editor.evaluate(()=>window.houseWorkshop.viewer.entities.values.length===window.houseWorkshop.landscape.entities.values.length),true,'Selected face is outlined in both panes');
    const live=await editor.evaluate(()=>({faces:window.houseWorkshop.state.house.faces.length,triangles:window.houseWorkshop.state.house.mesh.length,id:window.houseWorkshop.state.id}));console.log('Live extracted:',live);
    await editor.locator('summary').filter({hasText:'Account and collaboration'}).click();await editor.fill('#name','Owner');await editor.fill('#password','test-password-123');await editor.click('button[value=login]');await editor.waitForFunction(()=>window.houseWorkshop.state.user?.role==='owner');
    await editor.setInputFiles('#photo',{name:'live-facade.png',mimeType:'image/png',buffer:Buffer.from(photo,'base64')});await editor.waitForFunction(()=>window.houseWorkshop.state.handles);await editor.click('#save');await editor.waitForFunction(()=>window.houseWorkshop.state.record?.revision===1,null,{timeout:60000});await editor.click('#publish');await editor.waitForFunction(()=>window.houseWorkshop.state.record.published===1);
    await editor.screenshot({path:path.join(dir,'live-editor.png')});
    // Return must use the lower landscape camera, even when the isolated view differs.
    await editor.uncheck('#link-cameras');
    const returnCamera=await editor.evaluate(()=>{
      const w=window.houseWorkshop,C=window.Cesium,camera=w.landscape.camera;
      camera.setView({destination:C.Cartesian3.clone(camera.positionWC),orientation:{heading:1.2,pitch:-1.4,roll:.2}});
      w.viewer.camera.rotateRight(.6);
      return Object.fromEntries(['position','direction','up'].map(key=>{const p=camera[`${key}WC`];return [key,[p.x,p.y,p.z]];}));
    });
    await editor.click('#back-to-flytastic');await editor.waitForFunction(()=>window.flytastic?.ready,null,{timeout:120000});
    const restored=await editor.evaluate(()=>({camera:window.flytasticSession.diagnostics().camera,pitch:window.flytastic.pitch}));
    for(const key of ['position','direction','up'])assert.ok(Math.hypot(...restored.camera[key].map((v,i)=>v-returnCamera[key][i]))<(key==='position'?.001:1e-7),`Return preserves landscape camera ${key}`);
    assert.ok(Math.abs(restored.pitch+1.4)<1e-10,'Return keeps steep map-view pitch');
    await editor.close();await page.reload();
    for(let i=0;i<30;i++) {
      await page.waitForTimeout(3000);const state=await page.evaluate(()=>window.flytastic);
      if(i%5===0)console.log('Published reload:',JSON.stringify(state));
      if(state?.nearDetail?.customHouses>0)break;
    }
    await page.screenshot({path:path.join(dir,'live-reload-debug.png')});
    assert.ok(await page.evaluate(()=>window.flytastic?.nearDetail?.customHouses>0),'Published custom house becomes ready');
    assert.equal(await page.evaluate(()=>window.flytastic.error),'');
    await page.screenshot({path:path.join(dir,'live-landscape.png')});console.log('Published custom house loaded into live landscape.');
    await page.uncheck('#near-detail');await page.waitForTimeout(500);assert.equal(await page.evaluate(()=>window.flytastic.nearDetail.enabled),false);
    // Regression: Ritterhaus roof (feature 1) and walls (feature 8) share one UUID.
    const ritterSource={tile:{url:'https://3d.geo.admin.ch/ch.swisstopo.swissbuildings3d.3d/v1/20260520/11/1263/1462.b3dm',frame:[1,0,0,0,0,1,0,0,0,0,1,0,0,0,0,1],upAxis:'Y'},part:0,feature:1};
    const roofPage=await context.newPage(),wallPage=await context.newPage();
    for(const [p,feature] of [[roofPage,1],[wallPage,8]]) {
      p.on('pageerror',e=>errors.push(e.message));await p.goto(`${base}/house-editor.html#${encodeURIComponent(JSON.stringify({...ritterSource,feature}))}`);await p.waitForFunction(()=>window.houseWorkshop,null,{timeout:90000});
    }
    const roof=await roofPage.evaluate(()=>({id:window.houseWorkshop.state.id,house:window.houseWorkshop.state.house})),wall=await wallPage.evaluate(()=>({id:window.houseWorkshop.state.id,house:window.houseWorkshop.state.house}));
    assert.equal(roof.id,wall.id,'Ritterhaus roof and wall clicks open the same building');assert.deepEqual(roof.house,wall.house,'Both selections include identical complete geometry');
    assert.ok(roof.house.mesh.some(t=>t.color[0]<.6)&&roof.house.mesh.some(t=>t.color[0]>.6),'Complete Ritterhaus includes roof and walls');
    const wallFace=roof.house.faces.find(f=>f.color[0]>.6).id;await roofPage.selectOption('#faces',wallFace);
    await roofPage.setInputFiles('#photo',{name:'ritterhaus-test.png',mimeType:'image/png',buffer:Buffer.from(photo,'base64')});await roofPage.waitForFunction(()=>window.houseWorkshop.state.handles);await roofPage.click('#save');await roofPage.waitForFunction(()=>window.houseWorkshop.state.record?.revision===1,null,{timeout:60000});
    const components=await roofPage.evaluate(()=>window.houseWorkshop.state.record.source.members);assert.deepEqual(components,[{part:0,feature:1},{part:0,feature:8}]);
    await roofPage.click('#publish');await roofPage.waitForFunction(()=>window.houseWorkshop.state.record.published===1);
    await wallPage.click('#reload');await wallPage.waitForFunction(()=>window.houseWorkshop.state.record?.revision===1);assert.equal(await wallPage.evaluate(()=>Object.keys(window.houseWorkshop.state.record.edits).length),1,'Roof and wall selections use the same saved atlas');
    await roofPage.screenshot({path:path.join(dir,'ritterhaus-complete.png')});console.log('Ritterhaus grouped:',{id:roof.id,triangles:roof.house.mesh.length,faces:roof.house.faces.length,components});
    await roofPage.close();await wallPage.close();
    const [ritterEast,ritterNorth]=wgsToSwiss(8.7569766680246,47.23436480430264),ritterPose={eye:[ritterEast/1000,.49,-(ritterNorth/1000+.12)],yaw:Math.PI,pitch:-.5,roll:0,speed:180,destination:'interlaken'};
    await page.goto(`${base}/?model=swisstopo&detail=1${cameraHash(ritterPose)}`);await page.waitForFunction(()=>window.flytastic?.nearDetail?.customHouses>0,null,{timeout:120000});
    assert.equal(await page.evaluate(()=>window.flytastic.error),'');await page.screenshot({path:path.join(dir,'ritterhaus-landscape.png')});
  }
  assert.equal(await page.evaluate(()=>window.houseWorkshop?.state.views.error||''),'');
  assert.equal(errors.length,0,errors.join('\n'));assert.equal(dialogs.length,0,dialogs.join('\n'));
  await writeFile(path.join(dir,'report.json'),JSON.stringify({passed:true,id:saved.id,checks:['perspective editor','visible selected-face outline','free face switching without warnings','per-face working alignment','save-only texture updates','multiple faces','save and publish','stale writes','contributor draft','owner review','rollback','cold restart',...(process.env.LIVE_HOUSES==='1'?['live building selection and extraction','live published texture rendering','live detail disable','landscape camera return','Ritterhaus roof/wall identity and shared atlas','complete Ritterhaus landscape replacement']:[])],errors,dialogs},null,2));
  console.log(`House texture pipeline passed. Artifacts: ${dir}`);
}catch(e){console.error(logs);throw e;}finally{await browser?.close();server?.kill();}
