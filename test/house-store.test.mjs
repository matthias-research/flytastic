import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import {mkdtemp,mkdir,readFile,writeFile,readdir} from 'node:fs/promises';
import path from 'node:path';
import {createHash} from 'node:crypto';
import {createHouseStore,sourceKey} from '../lib/house-store.mjs';
import {prepareHouse} from '../public/house-geometry.js';
import {compactHouse} from '../public/house-layout.js';

const source={tile:{url:'https://3d.geo.admin.ch/ch.swisstopo.swissbuildings3d.3d/v1/20260520/demo.b3dm',frame:[1,0,0,0,0,1,0,0,0,0,1,0,0,0,0,1],upAxis:'Z'},part:0,feature:0};
const id=createHash('sha256').update(sourceKey(source)).digest('hex');
const triangles=[{points:[[0,0,0],[3,0,0],[0,4,0]],color:[.6,.6,.6]}],house=compactHouse(prepareHouse(triangles));
const jpeg=(size=4096,marker=1)=>Buffer.from([255,216,255,192,0,17,8,size>>8,size&255,size>>8,size&255,3,1,17,0,2,17,0,3,17,0,255,217,marker]);
async function setup(t,directory) {
  await mkdir('.local',{recursive:true});directory||=await mkdtemp(path.resolve('.local/house-store-test-'));
  const handler=createHouseStore(directory,{ownerKey:'test-owner-key'}),server=http.createServer((req,res)=>handler(req,res,new URL(req.url,'http://localhost')));
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));t.after(()=>new Promise(resolve=>server.close(resolve)));
  let cookie='';const send=async(route='',data,owner=false)=>{const r=await fetch(`http://127.0.0.1:${server.address().port}/api/house-textures${route}`,data===undefined?{headers:owner?{Cookie:cookie}:{}}:{method:'POST',headers:{'Content-Type':'application/json',...(owner?{Cookie:cookie}:{})},body:JSON.stringify(data)});const body=await r.json();if(r.headers.get('set-cookie'))cookie=r.headers.get('set-cookie').split(';')[0];return {status:r.status,body};};
  return {directory,send};
}
test('anonymous drafts render provisionally; hosting owner approval protects the rendered slot; only two textures survive',async t=>{
  const {directory,send}=await setup(t);await send('/session');await writeFile(path.join(directory,`prepared-${id}.json`),JSON.stringify({source,house}));
  assert.equal((await send('/register',{name:'root',password:'not-an-owner-account'})).status,404,'Registration and special usernames do not grant owner access');
  const save=(revision,marker,extra={})=>send(`/${id}/save`,{source,house,face:'f0',baseRevision:revision,atlas:`data:image/jpeg;base64,${jpeg(4096,marker).toString('base64')}`,...extra});
  let r=await save(0,1);assert.equal(r.status,200);assert.equal(r.body.finalized,false);assert.equal(r.body.pendingReview,true);assert.equal(r.body.published,1);
  r=await save(1,2);assert.equal(r.body.published,2);assert.equal((await readdir(path.join(directory,'assets'))).length,1);
  assert.equal((await send(`/${id}/publish`,{revision:2,baseRevision:2})).status,403);
  assert.equal((await send('/owner/login',{key:'wrong-key'})).status,401);assert.equal((await send('/owner/login',{key:'test-owner-key'})).status,200);
  assert.equal((await send('/reviews',undefined,true)).body.length,1);
  r=await send(`/${id}/publish`,{revision:2,baseRevision:2},true);assert.equal(r.body.finalized,true);assert.equal(r.body.pendingReview,false);const approvedAtlas=r.body.atlas;
  r=await save(2,3);assert.equal(r.body.published,2);assert.equal(r.body.pendingReview,true);assert.equal((await send(`/${id}?slot=rendered`)).body.atlas,approvedAtlas);
  const obsolete=r.body.atlas;await save(3,4);assert.equal((await readdir(path.join(directory,'assets'))).length,2);
  assert.equal((await send(`/${id}/publish`,{revision:3,baseRevision:3},true)).status,409,'Owner must review the latest draft');
  assert.equal((await save(3,5)).status,409);assert.equal((await save(4,5,{image:'source-photo',handles:[]})).status,400);
  assert.equal((await save(4,5,{atlas:`data:image/jpeg;base64,${jpeg(1024).toString('base64')}`})).status,400,'New saves require 4K');
  const state=JSON.parse(await readFile(path.join(directory,`${id}.json`),'utf8'));assert.equal(state.draft.revision,4);assert.equal(state.rendered.revision,2);
  assert.equal(state.draft.house.mesh,undefined);assert.equal(state.draft.edits.f0.image,undefined);assert.equal(state.draft.edits.f0.handles,undefined);
  assert.equal((await readdir(path.join(directory,'assets'))).includes(obsolete.split('/').pop()),false,'Superseded draft file is deleted');
  await send(`/${id}/publish`,{revision:4,baseRevision:4},true);assert.equal((await readdir(path.join(directory,'assets'))).length,1);assert.equal((await send('/reviews',undefined,true)).body.length,0);
  const interruptedIndex=JSON.parse(await readFile(path.join(directory,'index.json'),'utf8'));interruptedIndex[id].published=0;interruptedIndex[id].pendingReview=true;await writeFile(path.join(directory,'index.json'),JSON.stringify(interruptedIndex));
  const restarted=await setup(t,directory);r=await restarted.send(`/${id}?slot=rendered`);assert.equal(r.body.revision,4);assert.equal(r.body.finalized,true);
  const repaired=(await restarted.send()).body[0];assert.equal(repaired.revision,4);assert.equal(repaired.pendingReview,false,'Startup repairs an index write interrupted after the texture state commit');
});
test('legacy migration keeps visible pixels and frozen UVs, removes photos, geometry snapshots, accounts, and older versions',async t=>{
  await mkdir('.local',{recursive:true});const directory=await mkdtemp(path.resolve('.local/house-store-legacy-'));await mkdir(path.join(directory,'assets'));
  const old=prepareHouse(triangles,1024),names=['1'.repeat(64)+'.jpeg','2'.repeat(64)+'.jpeg','3'.repeat(64)+'.jpeg','4'.repeat(64)+'.png'];
  for(const name of names)await writeFile(path.join(directory,'assets',name),jpeg(1024));
  await writeFile(path.join(directory,'index.json'),JSON.stringify({[id]:{id,source,latest:3,published:1}}));await writeFile(path.join(directory,'users.json'),'[{"name":"root","role":"owner"}]');
  for(let revision=1;revision<=3;revision++)await writeFile(path.join(directory,`${id}-${revision}.json`),JSON.stringify({house:old,atlas:`/api/house-textures/assets/${names[revision-1]}`,revision,author:'old account',date:new Date().toISOString(),edits:{f0:{image:`/api/house-textures/assets/${names[3]}`,handles:[[0,0],[1,0],[1,1],[0,1]],provenance:'Own photo'}}}));
  const {send}=await setup(t,directory),r=await send(`/${id}`);assert.equal(r.status,200);assert.equal(r.body.house.size,4096);assert.equal(r.body.revision,3);assert.equal(r.body.finalized,true);assert.equal(r.body.edits.f0.provenance,'Own photo');
  assert.deepEqual((await readdir(path.join(directory,'assets'))).sort(),[names[0],names[2]]);assert.equal((await send(`/${id}?slot=rendered`)).body.revision,1);
  const files=await readdir(directory);assert.equal(files.includes('users.json'),false);assert.equal(files.some(name=>new RegExp(`^${id}-`).test(name)),false);
});
