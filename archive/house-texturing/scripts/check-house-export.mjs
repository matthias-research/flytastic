import assert from 'node:assert/strict';
import {mkdir,readFile} from 'node:fs/promises';
import {spawn} from 'node:child_process';
import {chromium} from 'playwright';
import path from 'node:path';

const port='3056',base=process.env.FLYTASTIC_DEPLOYMENT_URL||`http://127.0.0.1:${port}`,directory=path.resolve('.local/house-export-'+Date.now());
await mkdir(directory,{recursive:true});let server,browser,logs='';
function parse(bytes) {
  assert.equal(bytes.readUInt32LE(0),0x46546c67);assert.equal(bytes.readUInt32LE(4),2);assert.equal(bytes.readUInt32LE(8),bytes.length);
  const length=bytes.readUInt32LE(12),gltf=JSON.parse(bytes.subarray(20,20+length).toString()),bin=bytes.subarray(28+length);
  const image=gltf.images&&gltf.bufferViews[gltf.images[0].bufferView];
  assert.ok(!gltf.buffers[0].uri&&!gltf.images?.[0].uri);
  return {gltf,image:image?bin.subarray(image.byteOffset,image.byteOffset+image.byteLength):undefined};
}
try {
  if(!process.env.FLYTASTIC_DEPLOYMENT_URL){
    server=spawn(process.execPath,['server.mjs'],{env:{...process.env,PORT:port,FLYTASTIC_TEXTURES:directory,FLYTASTIC_OWNER_KEY:'export-test'},windowsHide:true,stdio:'pipe'});
    server.stdout.on('data',s=>logs+=s);server.stderr.on('data',s=>logs+=s);
    for(let i=0;i<80;i++){try{if((await fetch(base+'/api/models')).ok)break;}catch{}await new Promise(r=>setTimeout(r,100));}
  }
  browser=await chromium.launch({channel:process.env.FLYTASTIC_TEST_BROWSER||'msedge',headless:true});
  const page=await browser.newPage({viewport:{width:1280,height:900},acceptDownloads:true}),errors=[];let saves=0;
  page.on('pageerror',e=>errors.push(e.message));page.on('request',r=>{if(r.method()==='POST'&&r.url().endsWith('/save'))saves++;});
  await page.goto(base+'/house-editor.html?demo=1');await page.waitForFunction(()=>window.houseWorkshop?.state.views.modelReady,null,{timeout:60000});
  async function download(name) {
    const pending=page.waitForEvent('download');await page.locator('#download-glb').click();const file=await pending;
    assert.match(file.suggestedFilename(),/^house-.*\.glb$/);await file.saveAs(path.join(directory,name));
    return await readFile(path.join(directory,name));
  }
  const initial=await download('initial.glb'),parsed=parse(initial);
  assert.equal(parsed.gltf.accessors[0].count,await page.evaluate(()=>window.houseWorkshop.state.house.mesh.length*3));
  assert.equal(parsed.gltf.images,undefined);assert.equal(parsed.gltf.meshes[0].primitives[0].attributes.TEXCOORD_0,undefined);
  const png=await page.evaluate(()=>{const c=document.createElement('canvas');c.width=640;c.height=480;const ctx=c.getContext('2d');ctx.fillStyle='#26c9a3';ctx.fillRect(0,0,640,480);return c.toDataURL().split(',')[1];});
  await page.setInputFiles('#photo',{name:'facade.png',mimeType:'image/png',buffer:Buffer.from(png,'base64')});await page.waitForFunction(()=>!document.querySelector('#set').disabled);
  const unapplied=parse(await download('unapplied.glb'));assert.deepEqual(unapplied.image,parsed.image,'Unapplied photo alignment is excluded');
  await page.locator('#set').click();await page.waitForFunction(()=>window.houseWorkshop.state.stagedFaces.length>0&&!document.querySelector('#download-glb').disabled);
  const staged=await download('staged.glb'),stagedParsed=parse(staged);assert.equal(stagedParsed.gltf.images[0].mimeType,'image/png');
  const expected=await page.evaluate(async()=>{const {flattenAtlas}=await import('/house-atlas.js'),s=window.houseWorkshop.state;return (await flattenAtlas(s.house,s.workingTexture,s.colors)).toDataURL('image/png').split(',')[1];});
  assert.deepEqual(stagedParsed.image,Buffer.from(expected,'base64'),'The export includes the current photo texture over the house colors');assert.equal(saves,0,'Export never saves or publishes a texture');
  const reload=await page.evaluate(async data=>{
    const bytes=Uint8Array.from(atob(data),c=>c.charCodeAt(0)),url=URL.createObjectURL(new Blob([bytes],{type:'model/gltf-binary'}));
    const viewer=window.houseWorkshop.viewer;let model;
    try{model=await Cesium.Model.fromGltfAsync({url,incrementallyLoadTextures:false});viewer.scene.primitives.add(model);await new Promise((resolve,reject)=>{const timeout=setTimeout(()=>reject(Error('GLB did not become ready')),15000);const remove=viewer.scene.postRender.addEventListener(()=>{if(model.ready){clearTimeout(timeout);remove();resolve();}});});return {ready:model.ready,radius:model.boundingSphere.radius};}
    finally{if(model)viewer.scene.primitives.remove(model);URL.revokeObjectURL(url);}
  },staged.toString('base64'));
  assert.equal(reload.ready,true);assert.ok(reload.radius>0&&reload.radius<1000,'Export opens near its own origin at building scale');
  await page.setViewportSize({width:390,height:844});assert.ok(await page.locator('#download-glb').isVisible());await page.screenshot({path:path.join(directory,'phone-export.png')});
  assert.deepEqual(errors,[]);console.log('GLB checks passed: complete mesh and UVs, embedded saved/current texture, unapplied photo excluded, loader round trip, no texture save. Artifacts: '+directory);
}catch(e){console.error(logs);throw e;}finally{await browser?.close();server?.kill();}
