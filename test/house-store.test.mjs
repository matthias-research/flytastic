import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import {mkdtemp,mkdir,readFile,writeFile,readdir} from 'node:fs/promises';
import path from 'node:path';
import {createHash} from 'node:crypto';
import {createHouseStore,sourceKey} from '../lib/house-store.mjs';
import {prepareHouse} from '../public/house-geometry.js';
import {compactHouse} from '../public/house-layout.js';
import {optimizeHouse} from '../lib/house-optimize.mjs';
import {curvedHouse} from '../scripts/fixtures/curved-house.mjs';

const source={tile:{url:'https://3d.geo.admin.ch/ch.swisstopo.swissbuildings3d.3d/v1/20260520/demo.b3dm',frame:[1,0,0,0,0,1,0,0,0,0,1,0,0,0,0,1],upAxis:'Z'},part:0,feature:0};
const id=createHash('sha256').update(sourceKey(source)).digest('hex');
const triangles=[{points:[[0,0,0],[3,0,0],[0,4,0]],color:[.6,.6,.6]}],house=compactHouse(prepareHouse(triangles));
const png=(size=4096,marker=1)=>{const bytes=Buffer.alloc(34);Buffer.from('89504e470d0a1a0a','hex').copy(bytes);bytes.writeUInt32BE(13,8);bytes.write('IHDR',12);bytes.writeUInt32BE(size,16);bytes.writeUInt32BE(size,20);bytes[24]=8;bytes[25]=6;bytes[33]=marker;return bytes;};
async function setup(t,directory,options={}) {
  await mkdir('.local',{recursive:true});directory||=await mkdtemp(path.resolve('.local/house-store-test-'));
  const handler=createHouseStore(directory,{ownerKey:'test-owner-key',legacyEditing:true,...options}),server=http.createServer((req,res)=>handler(req,res,new URL(req.url,'http://localhost')));
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));t.after(()=>new Promise(resolve=>server.close(resolve)));
  let cookie='';const send=async(route='',data,owner=false,headers={})=>{const r=await fetch(`http://127.0.0.1:${server.address().port}/api/house-textures${route}`,data===undefined?{headers:{...(owner?{Cookie:cookie}:{}),...headers}}:{method:'POST',headers:{'Content-Type':'application/json',...(owner?{Cookie:cookie}:{}),...headers},body:JSON.stringify(data)});const body=await r.json();if(r.headers.get('set-cookie'))cookie=r.headers.get('set-cookie').split(';')[0];return {status:r.status,body,setCookie:r.headers.get('set-cookie')};};
  return {directory,send};
}

test('multi-face saves validate the complete selection and retain attribution for every face',async t=>{
  const {directory,send}=await setup(t);
  const multi=compactHouse(prepareHouse([...triangles,...triangles.map(t=>({...t,points:t.points.map(([x,y,z])=>[x,y,z+2])}))]));
  await writeFile(path.join(directory,`prepared-${id}.json`),JSON.stringify({source,house:multi}));
  const data={source,house:multi,faces:multi.faces.map(f=>f.id),baseRevision:0,atlas:`data:image/png;base64,${png().toString('base64')}`,provenance:'Shared photo'};
  for(const faces of [[],['missing'],['f0','f0'],'f0',null])assert.equal((await send(`/${id}/save`,{...data,faces})).status,400);
  const result=await send(`/${id}/save`,data);assert.equal(result.status,200);
  const stored=JSON.parse(await readFile(path.join(directory,`${id}.json`),'utf8'));
  assert.deepEqual(Object.keys(stored.draft.edits),data.faces);
  for(const face of data.faces)assert.equal(stored.draft.edits[face].provenance,'Shared photo');
  assert.equal((await send(`/${id}/save`,data)).status,409);
});

test('unsupported building preparation reports its cause and preserves saved textures',async t=>{
  const {directory,send}=await setup(t);
  await writeFile(path.join(directory,`prepared-${id}.json`),JSON.stringify({source,house}));
  const saved=await send(`/${id}/save`,{source,house,face:'f0',baseRevision:0,atlas:`data:image/png;base64,${png().toString('base64')}`});
  assert.equal(saved.status,200);
  const complex=[{points:[[0,0,0],[1,0,0],[2,0,0]],color:[.6,.6,.6]}];
  const response=await send('/prepare',{source,triangles:complex,upgrade:true,baseRevision:1});
  assert.equal(response.status,422);
  assert.match(response.body.error,/no non-degenerate triangles/);
  assert.doesNotMatch(response.body.error,/storage failed/i);
  const retained=await send(`/${id}`);
  assert.equal(retained.body.atlas,saved.body.atlas);
  assert.equal(retained.body.revision,1);
});

test('house colors save without layouts or assets, retain photo bytes on color edits, and survive texture reset',async t=>{
  const {directory,send}=await setup(t),colors={'1111111111111111':'#123456','2222222222222222':'#abcdef'};
  const first=await send(`/${id}/save`,{source,colors,baseRevision:0});assert.equal(first.status,200);
  assert.equal(first.body.house,null);assert.equal(first.body.atlas,null);assert.deepEqual(first.body.colors,colors);
  assert.equal((await readdir(directory)).some(n=>n.startsWith('prepared-')||n==='assets'),false);
  for(const colors of [null,[],'#fff',{wall:'#fff'},{'1111111111111111':'#12345g'},{'1111111111111111':true}])assert.equal((await send(`/${id}/save`,{source,colors,baseRevision:1})).status,400);
  await writeFile(path.join(directory,`prepared-${id}.json`),JSON.stringify({source,house}));
  const photo=await send(`/${id}/save`,{source,colors,house,faces:['f0'],baseRevision:1,atlas:`data:image/png;base64,${png().toString('base64')}`});
  assert.equal(photo.status,200);assert.ok(photo.body.atlas.endsWith('.png'));
  const changed=await send(`/${id}/save`,{source,colors:{...colors,'1111111111111111':'#ff0000'},baseRevision:2});
  assert.equal(changed.status,200);assert.equal(changed.body.atlas,photo.body.atlas);assert.deepEqual(changed.body.house,photo.body.house);assert.deepEqual(changed.body.edits,photo.body.edits);
  const assets=await readdir(path.join(directory,'assets'));assert.equal(assets.length,1);
  const stale=await send(`/${id}/save`,{source,colors,baseRevision:2});assert.equal(stale.status,409);
  const reset=await send(`/${id}/save`,{source,resetTextures:true,baseRevision:3});assert.equal(reset.status,200);
  assert.equal(reset.body.house,null);assert.equal(reset.body.atlas,null);assert.deepEqual(reset.body.colors,changed.body.colors);assert.deepEqual(reset.body.edits,{});
  assert.deepEqual(await readdir(path.join(directory,'assets')),[]);
  const restarted=await setup(t,directory),loaded=await restarted.send(`/${id}`);assert.deepEqual(loaded.body.colors,changed.body.colors);assert.equal(loaded.body.house,null);
});

test('reset clears persisted assignments and rejects invalid cleared faces',async t=>{
  const {directory,send}=await setup(t);
  await writeFile(path.join(directory,`prepared-${id}.json`),JSON.stringify({source,house}));
  const data={source,house,faces:['f0'],baseRevision:0,atlas:`data:image/png;base64,${png().toString('base64')}`};
  assert.equal((await send(`/${id}/save`,data)).status,200);
  for(const clearedFaces of [['missing'],['f0','f0'],'f0',null])assert.equal((await send(`/${id}/save`,{...data,baseRevision:1,clearedFaces})).status,400);
  const reset=await send(`/${id}/save`,{...data,baseRevision:1,clearedFaces:['f0']});
  assert.equal(reset.status,200);assert.deepEqual(reset.body.edits,{});
  const loaded=await send(`/${id}`);assert.deepEqual(loaded.body.edits,{});assert.deepEqual(loaded.body.house,house);
  const filled=await send(`/${id}/save`,{...data,baseRevision:2,clearedFaces:[]});
  assert.equal(filled.status,200);assert.deepEqual(Object.keys(filled.body.edits),['f0']);
});

test('indexed UV layouts save more than 800 faces and survive storage restart',async t=>{
  const triangles=curvedHouse(),layout=compactHouse(await optimizeHouse(triangles,{budgetMs:0}));
  const {directory,send}=await setup(t,undefined,{clientPreparation:true});
  for(const change of [h=>{h.uvIndices[0][0]=h.uvs.length;},h=>{h.uvCharts.pop();},h=>{h.uvs[0][0]=NaN;},h=>{h.faces[0].members.push(h.faces[1].members[0]);}]){
    const bad=structuredClone(layout);change(bad);
    assert.equal((await send('/prepare',{source,triangles,house:bad})).status,400,'Malformed indexed layouts are rejected before storage');
  }
  assert.equal((await send('/prepare',{source,triangles,house:layout})).status,200);
  const faces=layout.faces.slice(-2).map(f=>f.id),saved=await send(`/${id}/save`,{source,house:layout,faces,baseRevision:0,atlas:`data:image/png;base64,${png().toString('base64')}`});
  assert.equal(saved.status,200);assert.ok(saved.body.house.faces.length>800);
  assert.deepEqual(Object.keys(saved.body.edits),faces);
  const restarted=await setup(t,directory),loaded=await restarted.send(`/${id}`);
  assert.equal(loaded.body.house.version,4);assert.deepEqual(loaded.body.house.uvIndices,layout.uvIndices);assert.deepEqual(loaded.body.house.uvs,layout.uvs);
  assert.deepEqual(await readFile(path.join(directory,'assets',loaded.body.atlas.split('/').pop())),png());
});

test('obsolete unsaved UV caches regenerate while saved layouts stay frozen',async t=>{
  const {directory,send}=await setup(t,undefined,{clientPreparation:true});
  const current=compactHouse(await optimizeHouse(triangles,{budgetMs:0})),obsolete=structuredClone(current);
  obsolete.optimization={algorithm:'xatlas-0.2.0',coverage:.0001};
  await writeFile(path.join(directory,`prepared-${id}.json`),JSON.stringify({source,house:obsolete}));
  assert.equal((await send('/prepare',{source})).body.requiresPreparation,true);
  assert.equal((await send('/prepare',{source,triangles,house:current})).status,200);
  assert.equal((await send('/prepare',{source})).body.cached,true);
  // A saved texture's frozen layout must not be silently replaced by a new packer.
  await writeFile(path.join(directory,`prepared-${id}.json`),JSON.stringify({source,house:obsolete}));
  assert.equal((await send(`/${id}/save`,{source,house:obsolete,face:'f0',baseRevision:0,atlas:`data:image/png;base64,${png().toString('base64')}`})).status,200);
  assert.deepEqual((await send('/prepare',{source})).body.house,obsolete);
});
test('anonymous drafts render provisionally; hosting owner approval protects the rendered slot; only two textures survive',async t=>{
  const {directory,send}=await setup(t);await send('/session');await writeFile(path.join(directory,`prepared-${id}.json`),JSON.stringify({source,house}));
  assert.equal((await send('/register',{name:'root',password:'not-an-owner-account'})).status,404,'Registration and special usernames do not grant owner access');
  const save=(revision,marker,extra={})=>send(`/${id}/save`,{source,house,face:'f0',baseRevision:revision,atlas:`data:image/png;base64,${png(4096,marker).toString('base64')}`,...extra});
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
  assert.equal((await save(4,5,{atlas:`data:image/png;base64,${png(1024).toString('base64')}`})).status,400,'New saves require 4K');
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
  const old=prepareHouse(triangles,1024),names=['1'.repeat(64)+'.png','2'.repeat(64)+'.png','3'.repeat(64)+'.png','4'.repeat(64)+'.png'];
  for(const name of names)await writeFile(path.join(directory,'assets',name),png(1024));
  await writeFile(path.join(directory,'index.json'),JSON.stringify({[id]:{id,source,latest:3,published:1}}));await writeFile(path.join(directory,'users.json'),'[{"name":"root","role":"owner"}]');
  for(let revision=1;revision<=3;revision++)await writeFile(path.join(directory,`${id}-${revision}.json`),JSON.stringify({house:old,atlas:`/api/house-textures/assets/${names[revision-1]}`,revision,author:'old account',date:new Date().toISOString(),edits:{f0:{image:`/api/house-textures/assets/${names[3]}`,handles:[[0,0],[1,0],[1,1],[0,1]],provenance:'Own photo'}}}));
  const {send}=await setup(t,directory),r=await send(`/${id}`);assert.equal(r.status,200);assert.equal(r.body.house.size,4096);assert.equal(r.body.revision,3);assert.equal(r.body.finalized,true);assert.equal(r.body.edits.f0.provenance,'Own photo');
  assert.deepEqual((await readdir(path.join(directory,'assets'))).sort(),[names[0],names[2]]);assert.equal((await send(`/${id}?slot=rendered`)).body.revision,1);
  const files=await readdir(directory);assert.equal(files.includes('users.json'),false);assert.equal(files.some(name=>new RegExp(`^${id}-`).test(name)),false);
});


test('public drafts and owner discard preserve approval, reject stale writes, and survive restart',async t=>{
  const {directory,send}=await setup(t);
  await send('/session');await writeFile(path.join(directory,`prepared-${id}.json`),JSON.stringify({source,house}));
  const save=(baseRevision,marker)=>send(`/${id}/save`,{source,house,face:'f0',baseRevision,atlas:`data:image/png;base64,${png(4096,marker).toString('base64')}`});
  await save(0,1);await send('/owner/login',{key:'test-owner-key'});
  await send(`/${id}/publish`,{revision:1,baseRevision:1},true);
  const approved=(await send(`/${id}?slot=rendered`)).body.atlas;
  await save(1,2);
  assert.equal((await send()).body[0].revision,2,'Public index follows the newest draft after approval');
  assert.notEqual((await send(`/${id}?slot=draft`)).body.atlas,approved);
  assert.equal((await send(`/${id}/discard`,{revision:2,baseRevision:2})).status,403);
  await save(2,3);
  assert.equal((await send(`/${id}/discard`,{revision:2,baseRevision:2},true)).status,409);
  let r=await send(`/${id}/discard`,{revision:3,baseRevision:3},true);
  assert.equal(r.status,200);assert.equal(r.body.atlas,approved);assert.equal(r.body.pendingReview,false);
  assert.equal(r.body.latest,4,'Discard advances the concurrency token');
  assert.equal((await send('/reviews',undefined,true)).body.length,0);
  assert.equal((await readdir(path.join(directory,'assets'))).length,1);
  assert.equal((await save(1,4)).status,409,'Pre-discard browser cannot overwrite the restored texture');
  assert.equal((await save(3,4)).status,409,'Discarded draft cannot be resurrected by a stale save');
  r=await save(4,4);assert.equal(r.status,200);assert.equal(r.body.revision,5);
  assert.equal((await send(`/${id}?slot=rendered`)).body.atlas,approved);
  const restarted=await setup(t,directory);assert.equal((await restarted.send()).body[0].revision,5);
  assert.equal((await restarted.send(`/${id}`)).body.pendingReview,true);
});

test('discarding an unapproved house removes public pixels and prevents revision reuse',async t=>{
  const {directory,send}=await setup(t);await send('/session');
  const prepare=()=>writeFile(path.join(directory,`prepared-${id}.json`),JSON.stringify({source,house}));
  const save=baseRevision=>send(`/${id}/save`,{source,house,face:'f0',baseRevision,atlas:`data:image/png;base64,${png().toString('base64')}`});
  await prepare();await save(0);await send('/owner/login',{key:'test-owner-key'});
  assert.equal((await send(`/${id}/discard`,{revision:1,baseRevision:1},true)).body.removed,true);
  assert.deepEqual((await send()).body,[]);assert.equal((await send(`/${id}`)).body,null);
  assert.equal((await readdir(path.join(directory,'assets'))).length,0);
  const restarted=await setup(t,directory);assert.deepEqual((await restarted.send()).body,[]);
  assert.equal((await restarted.send(`/${id}?baseline=1`)).body.latest,2);
  await prepare();assert.equal((await save(0)).status,409);assert.equal((await save(1)).status,409);
  const r=await save(2);assert.equal(r.status,200);assert.equal(r.body.revision,3);
});


test('HTTPS tunnel origin is explicit and owner cookies are secure on the public host',async t=>{
  const {send}=await setup(t,undefined,{publicOrigin:'https://phone-preview.example'});
  const loginHeaders={Origin:'https://phone-preview.example',Host:'phone-preview.example'};
  let result=await send('/owner/login',{key:'test-owner-key'},false,loginHeaders);
  assert.equal(result.status,200);assert.match(result.setCookie,/; Secure/);
  result=await send('/logout',{},true,loginHeaders);assert.equal(result.status,200);assert.match(result.setCookie,/; Secure/);
  assert.equal((await send('/owner/login',{key:'test-owner-key'},false,{Origin:'https://untrusted.example'})).status,403);
  assert.equal((await send('/owner/login',{key:'test-owner-key'},false,{Origin:'null'})).status,403);
  result=await send('/owner/login',{key:'test-owner-key'});assert.equal(result.status,200);assert.doesNotMatch(result.setCookie,/; Secure/,'Local HTTP owner access remains usable');
});

test('unconfigured HTTPS origins and spoofed proxy headers do not authorize writes',async t=>{
  const {send}=await setup(t,undefined,{publicOrigin:undefined});
  assert.equal((await send('/owner/login',{key:'test-owner-key'},false,{Origin:'https://phone-preview.example','X-Forwarded-Host':'phone-preview.example','X-Forwarded-Proto':'https'})).status,403);
  assert.throws(()=>createHouseStore('.local/invalid-origin',{publicOrigin:'https://example.com/private'}),/without a path/);
});
