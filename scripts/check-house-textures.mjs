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
async function unlockOwner(page){await page.locator('summary').filter({hasText:'Owner controls'}).click();await page.fill('#owner-key',ownerKey);await page.getByRole('button',{name:'Unlock owner controls'}).click();await page.waitForFunction(()=>window.houseWorkshop.state.user?.role==='owner');}
async function waitSaved(page,revision){await page.waitForFunction(r=>window.houseWorkshop.state.record?.revision===r&&document.getElementById('atlas-preview').getAttribute('src')===window.houseWorkshop.state.record.atlas&&!document.getElementById('faces').disabled,revision,{timeout:60000});}
const samples=async(page,faceId)=>page.evaluate(async id=>{
  const {faceToAtlas}=await import('/house-geometry.js'),s=window.houseWorkshop.state,f=s.house.faces.find(f=>f.id===id),image=new Image();image.src=s.record.atlas;await image.decode();
  const c=document.createElement('canvas');c.width=c.height=image.width;const ctx=c.getContext('2d');ctx.drawImage(image,0,0);
  return [[1/3,1/3,1/3],[.6,.2,.2],[.2,.6,.2]].map(weights=>{const p=[0,1].map(i=>f.points[0].reduce((n,p,j)=>n+p[i]*weights[j],0)),q=faceToAtlas(f,p);return [...ctx.getImageData(Math.floor(q[0]*image.width/s.house.size),Math.floor(q[1]*image.height/s.house.size),1,1).data];});
},faceId);
try {
  await start();browser=await chromium.launch({channel:'chrome',headless:true});const context=await browser.newContext({viewport:{width:1500,height:1000}}),page=await context.newPage(),errors=[],dialogs=[],uploads=[];
  context.on('dialog',dialog=>{dialogs.push(dialog.type()+': '+dialog.message());void dialog.dismiss();});
  context.on('request',request=>{if(request.url().endsWith('/save'))uploads.push(request.postDataJSON());});
  page.on('pageerror',e=>errors.push(e.message));
  await page.goto(base+'/house-editor.html?demo=1');await page.waitForFunction(()=>window.houseWorkshop,null,{timeout:60000});
  assert.equal(await page.locator('#faces option').count(),6);
  const frozenLayout=await page.evaluate(()=>window.houseWorkshop.state.house);assert.equal(frozenLayout.size,4096);assert.equal(frozenLayout.version,3);
  await page.reload();await page.waitForFunction(()=>window.houseWorkshop);assert.deepEqual(await page.evaluate(()=>window.houseWorkshop.state.house),frozenLayout,'Layout is frozen across page loads');
  const unsavedPreparation=await page.evaluate(async()=>{
    const h=window.houseWorkshop.state.house,source={tile:{url:'https://3d.geo.admin.ch/ch.swisstopo.swissbuildings3d.3d/v1/20260520/demo.b3dm',frame:[1,0,0,0,0,1,0,0,0,0,1,0,0,0,0,1],upAxis:'Z'},part:0,feature:77};
    const triangles=h.mesh.map(t=>({...t,points:t.points.map(p=>p.map((v,i)=>v+h.origin[i]))}));
    const send=()=>fetch('/api/house-textures/prepare',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({source,triangles})}).then(async r=>{if(!r.ok)throw Error(await r.text());return r.json();});
    return {source,results:await Promise.all([send(),send()])};
  });
  assert.deepEqual(unsavedPreparation.results[0].house,unsavedPreparation.results[1].house);assert.ok(unsavedPreparation.results.some(r=>r.cached));
  assert.equal(unsavedPreparation.results[0].house.mesh,undefined,'Prepared layout has no source vertices');
  const camerasMatch=()=>{const w=window.houseWorkshop,C=window.Cesium;return C.Cartesian3.distance(w.viewer.camera.positionWC,w.landscape.camera.positionWC)<1e-4&&C.Cartesian3.distance(w.viewer.camera.directionWC,w.landscape.camera.directionWC)<1e-8;};
  await page.waitForFunction(camerasMatch);await page.evaluate(()=>{const c=window.houseWorkshop.viewer.camera;c.rotateRight(.35);c.zoomIn(3);});await page.waitForFunction(camerasMatch);
  await page.uncheck('#link-cameras');const fixed=await page.evaluate(()=>{const p=window.houseWorkshop.landscape.camera.positionWC;return [p.x,p.y,p.z];});
  await page.evaluate(()=>window.houseWorkshop.viewer.camera.rotateRight(.3));await page.waitForTimeout(200);
  const unlinked=await page.evaluate(()=>{const p=window.houseWorkshop.landscape.camera.positionWC;return [p.x,p.y,p.z];});assert.ok(Math.hypot(...unlinked.map((v,i)=>v-fixed[i]))<1e-6);
  await page.click('#match-views');await page.waitForFunction(camerasMatch);await page.check('#link-cameras');await page.click('#reset-view');
  const initialAtlas=await page.locator('#atlas-preview').getAttribute('src'),firstFace=await page.evaluate(()=>window.houseWorkshop.state.faceId),other=await page.evaluate(()=>window.houseWorkshop.state.house.faces.find(f=>f.id!==window.houseWorkshop.state.faceId).id);
  assert.ok(await page.evaluate(()=>window.houseWorkshop.viewer.entities.values.length)>0);
  const photo=await page.evaluate(()=>{const c=document.createElement('canvas');c.width=600;c.height=500;const x=c.getContext('2d');x.fillStyle='#ca451e';x.fillRect(0,0,600,500);x.fillStyle='#fff';x.fillRect(80,60,150,180);x.fillStyle='#154a9b';x.fillRect(360,260,160,180);return c.toDataURL('image/png').split(',')[1];});
  await page.setInputFiles('#photo',{name:'facade.png',mimeType:'image/png',buffer:Buffer.from(photo,'base64')});await page.waitForFunction(()=>!document.getElementById('save').disabled);
  assert.equal(await page.evaluate(()=>window.houseWorkshop.state.user),null,'Contributor has no account or owner session');
  const originalHandles=await page.evaluate(()=>window.houseWorkshop.state.handles);
  const invalidDrop=await page.evaluateHandle(()=>{const data=new DataTransfer();data.items.add(new File(['not an image'],'notes.txt',{type:'text/plain'}));return data;});
  await page.dispatchEvent('#alignment','drop',{dataTransfer:invalidDrop});await invalidDrop.dispose();await page.waitForFunction(()=>document.getElementById('status').dataset.error==='true');
  assert.deepEqual(await page.evaluate(()=>window.houseWorkshop.state.handles),originalHandles);
  await page.selectOption('#handle','1');await page.fill('#handle-y','120');await page.locator('#handle-y').press('Tab');
  const firstAlignment=await page.evaluate(()=>window.houseWorkshop.state.handles);await page.selectOption('#faces',other);
  assert.equal(await page.locator('#photo-dropzone').evaluate(e=>e.classList.contains('has-photo')),true);
  await page.fill('#handle-y','145');await page.locator('#handle-y').press('Tab');const secondAlignment=await page.evaluate(()=>window.houseWorkshop.state.handles);
  await page.selectOption('#faces',firstFace);assert.deepEqual(await page.evaluate(()=>window.houseWorkshop.state.handles),firstAlignment);
  assert.equal(await page.locator('#atlas-preview').getAttribute('src'),initialAtlas);assert.equal(dialogs.length,0);
  await page.click('#save');await waitSaved(page,1);
  assert.equal(await page.locator('#atlas-preview').evaluate(i=>i.naturalWidth),4096);
  assert.equal(await page.locator('#atlas-preview').evaluate(i=>i.naturalHeight),4096);
  assert.deepEqual(await page.evaluate(()=>Object.keys(window.houseWorkshop.state.record.edits)),[firstFace]);
  assert.equal(await page.evaluate(()=>window.houseWorkshop.state.record.finalized),false);
  let manifest=await (await fetch(base+'/api/house-textures')).json();assert.equal(manifest[0].revision,1);assert.equal(manifest[0].finalized,false,'First save renders provisionally');
  const firstPixels=await samples(page,firstFace);
  const savedHouse=await page.evaluate(()=>({id:window.houseWorkshop.state.id,face:window.houseWorkshop.state.faceId,edits:window.houseWorkshop.state.record.edits}));
  const saved=savedHouse;
  await page.selectOption('#faces',other);assert.deepEqual(await page.evaluate(()=>window.houseWorkshop.state.handles),secondAlignment);
  const savedAtlas=await page.locator('#atlas-preview').getAttribute('src');
  const drop=await page.evaluateHandle(body=>{const d=new DataTransfer();d.items.add(new File([Uint8Array.from(atob(body),c=>c.charCodeAt(0))],'second.png',{type:'image/png'}));return d;},photo);
  await page.dispatchEvent('#alignment','dragenter',{dataTransfer:drop});assert.equal(await page.locator('#photo-dropzone').evaluate(e=>e.classList.contains('drop-active')),true);
  await page.dispatchEvent('#alignment','drop',{dataTransfer:drop});await drop.dispose();await page.waitForFunction(()=>!document.getElementById('save').disabled);
  assert.equal(await page.locator('#atlas-preview').getAttribute('src'),savedAtlas);await page.click('#save');await waitSaved(page,2);
  const preserved=await samples(page,firstFace);firstPixels.forEach((p,i)=>p.forEach((v,j)=>assert.ok(Math.abs(v-preserved[i][j])<=15,'Another face save preserves existing texture pixels')));
  manifest=await (await fetch(base+'/api/house-textures')).json();assert.equal(manifest[0].revision,2);assert.equal(manifest[0].finalized,false,'Provisional rendering follows every save until approval');
  assert.equal(await page.locator('#publish').isDisabled(),true);
  const forbidden=await page.evaluate(async()=>{const s=window.houseWorkshop.state;return (await fetch('/api/house-textures/'+s.id+'/publish',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({revision:2,baseRevision:2})})).status;});assert.equal(forbidden,403);
  await unlockOwner(page);assert.match(await page.locator('#review-count').textContent(),/1 draft/);await page.click('#publish');await page.waitForFunction(()=>window.houseWorkshop.state.record.finalized&&!window.houseWorkshop.state.record.pendingReview);
  const approvedAtlas=await page.locator('#atlas-preview').getAttribute('src');
  const contributor=await browser.newContext(),cp=await contributor.newPage();await cp.goto(base+'/house-editor.html?id='+saved.id);await cp.waitForFunction(()=>window.houseWorkshop);
  await cp.setInputFiles('#photo',{name:'contribution.png',mimeType:'image/png',buffer:Buffer.from(photo,'base64')});await cp.waitForFunction(()=>!document.getElementById('save').disabled);await cp.click('#save');await waitSaved(cp,3);
  manifest=await (await fetch(base+'/api/house-textures')).json();assert.equal(manifest[0].revision,2,'Finalized rendering is protected from anonymous draft saves');assert.equal(manifest[0].pendingReview,true);
  assert.equal((await (await fetch(base+'/api/house-textures/'+saved.id+'?slot=rendered')).json()).atlas,approvedAtlas);
  const replacedDraft=await cp.locator('#atlas-preview').getAttribute('src');await cp.selectOption('#handle','1');await cp.fill('#handle-y','170');await cp.locator('#handle-y').press('Tab');await cp.click('#save');await waitSaved(cp,4);
  assert.equal((await fetch(base+replacedDraft)).status,404,'Superseded draft texture file is deleted');
  const stale=await page.evaluate(async()=>{const s=window.houseWorkshop.state;return (await fetch('/api/house-textures/'+s.id+'/publish',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({revision:2,baseRevision:2})})).status;});assert.equal(stale,409,'Owner cannot approve an unseen newer draft');
  await page.click('#reviews-load');await page.waitForFunction(()=>document.getElementById('reviews').textContent.includes('Draft 4'));
  await page.click('#reload');await waitSaved(page,4);await page.click('#publish');await page.waitForFunction(()=>!window.houseWorkshop.state.record.pendingReview);
  await page.waitForFunction(()=>document.getElementById('reviews').children.length===0);assert.equal((await fetch(base+approvedAtlas)).status,404,'Previous finalized texture is removed after approval');
  await page.screenshot({path:path.join(dir,'editor.png')});
  const legacyData=await page.evaluate(async photo=>{
    const {prepareHouse}=await import('/house-geometry.js'),{bakeAtlas}=await import('/house-atlas.js'),s=window.houseWorkshop.state;
    const source=structuredClone(s.record.source),triangles=s.house.mesh.map(t=>({...t,points:t.points.map(p=>p.map((v,i)=>v+s.house.origin[i]))}));source.feature=1;
    const house=prepareHouse([...triangles,...triangles]),f=house.faces[0],image='data:image/png;base64,'+photo,handles=[[72,60],[528,60],[528,440],[72,440]],atlas=await bakeAtlas(house,{[f.id]:{image,handles}});
    return {source,house,face:f.id,atlas:atlas.toDataURL('image/jpeg',.92)};
  },photo);
  const legacyId=createHash('sha256').update(sourceKey(legacyData.source)).digest('hex');legacyData.house=compactHouse(legacyData.house);
  await writeFile(path.join(dir,'prepared-'+legacyId+'.json'),JSON.stringify({source:legacyData.source,house:legacyData.house}));
  await page.evaluate(async data=>{const r=await fetch('/api/house-textures/'+data.id+'/save',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({...data.value,baseRevision:0})});if(!r.ok)throw Error(await r.text());},{id:legacyId,value:legacyData});
  const legacy=await context.newPage();await legacy.goto(base+'/house-editor.html?id='+legacyId);await legacy.waitForFunction(()=>window.houseWorkshop);
  assert.ok(await legacy.evaluate(()=>window.houseWorkshop.viewer.entities.values.length)>0,'Legacy duplicate geometry receives a recovered outline');
  await legacy.selectOption('#faces',legacyData.face);const legacyPixels=await samples(legacy,legacyData.face);
  await legacy.click('#upgrade-uvs');await waitSaved(legacy,2);assert.equal(await legacy.evaluate(()=>window.houseWorkshop.state.house.version),3);
  const legacyAfter=await samples(legacy,legacyData.face);legacyPixels.forEach((p,i)=>p.forEach((v,j)=>assert.ok(Math.abs(v-legacyAfter[i][j])<=40,'UV optimization transfers the saved atlas without originals')));
  await legacy.close();await contributor.close();
  for(const upload of uploads){assert.equal(upload.image,undefined);assert.equal(upload.handles,undefined);assert.equal(upload.house.mesh,undefined);}
  const state=JSON.parse(await readFile(path.join(dir,saved.id+'.json'),'utf8'));assert.equal(state.draft.revision,4);assert.equal(state.rendered.revision,4);assert.equal(state.draft.house.mesh,undefined);
  const assetFiles=await readdir(path.join(dir,'assets'));assert.ok(assetFiles.every(n=>n.endsWith('.jpeg')));assert.ok(assetFiles.length<=3,'Two slots per house, with matching slots deduplicated');
  await new Promise(resolve=>{server.once('exit',resolve);server.kill();});await start();
  await page.goto(base+'/house-editor.html?id='+saved.id);await page.waitForFunction(()=>window.houseWorkshop);
  assert.equal(await page.evaluate(()=>window.houseWorkshop.state.record.revision),4);assert.equal(await page.evaluate(()=>window.houseWorkshop.state.user),null);
  assert.equal(await page.evaluate(()=>window.houseWorkshop.state.handles),undefined,'Original photographs and alignment are not retained');
  const coldPrepared=await page.evaluate(async source=>{const r=await fetch('/api/house-textures/prepare',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({source,triangles:[]})});if(!r.ok)throw Error(await r.text());return r.json();},unsavedPreparation.source);
  assert.equal(coldPrepared.cached,true);assert.deepEqual(coldPrepared.house,unsavedPreparation.results[0].house);
  if(process.env.LIVE_HOUSES==='1') {
    const [east,north]=wgsToSwiss(8.541347,47.373),pose={eye:[east/1000,.62,-north/1000],yaw:155*Math.PI/180,pitch:-.35,roll:0,speed:180,destination:'interlaken'};
    await page.goto(`${base}/?model=swisstopo&detail=1${cameraHash(pose)}`);
    await page.waitForFunction(()=>window.flytastic?.ready&&window.flytastic.nearDetail?.houses>0,null,{timeout:180000});
    console.log('Live houses loaded. Picking a building…');
    let editor;page.on('popup',p=>editor=p);await page.click('#edit-house');
    for(let y=320;y<900&&!editor;y+=50)for(let x=560;x<1450&&!editor;x+=60){await page.mouse.click(x,y);await page.waitForTimeout(25);}
    assert.ok(editor,'A live building can be selected');editor.on('pageerror',e=>errors.push(e.message));
    await editor.waitForFunction(()=>window.houseWorkshop||document.getElementById('status')?.dataset.error==='true',null,{timeout:90000});
    if(!await editor.evaluate(()=>Boolean(window.houseWorkshop))){await editor.screenshot({path:path.join(dir,'live-editor-error.png')});throw Error((await editor.locator('#status').textContent())+' '+editor.url());}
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
    await unlockOwner(editor);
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
  await writeFile(path.join(dir,'report.json'),JSON.stringify({passed:true,id:saved.id,checks:['perspective editor','visible selected-face outline','free face switching without warnings','per-face working alignment','save-only texture updates','multiple faces','anonymous contributions','4K texture-only saves','provisional rendering','protected finalized rendering','owner review queue','obsolete texture deletion','stale approval rejection','compact geometry reload','cold restart',...(process.env.LIVE_HOUSES==='1'?['live building selection and extraction','live published texture rendering','live detail disable','landscape camera return','Ritterhaus roof/wall identity and shared atlas','complete Ritterhaus landscape replacement']:[])],errors,dialogs},null,2));
  console.log(`House texture pipeline passed. Artifacts: ${dir}`);
}catch(e){console.error(logs);throw e;}finally{await browser?.close();server?.kill();}
