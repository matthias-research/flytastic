import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {mkdtemp,mkdir,readdir} from 'node:fs/promises';
import path from 'node:path';
import {appearanceKey,validateAppearance} from '../public/house-appearance.js';
import {createHouseStore} from '../lib/house-store.mjs';
import {createCloudStorage} from '../cloudflare/storage.mjs';
import {callHouseStore} from '../cloudflare/http-adapter.mjs';

const uuid='a5dbf073-1854-4841-a122-849e744be33c';
const source={tile:{url:'https://3d.geo.admin.ch/ch.swisstopo.swissbuildings3d.3d/v1/20260520/demo.b3dm',frame:[1,0,0,0,0,1,0,0,0,0,1,0,0,0,0,1]},part:0,feature:0,buildingId:uuid,members:[{part:0,feature:0},{part:1,feature:0}]};
const id=createHash('sha256').update(appearanceKey(source)).digest('hex');
const settings={roofColor:'#832211',wallColor:'#eeeecc',windows:false,windowWidthRatio:1,windowHeightRatio:0.8,windowSpacing:0,shutters:true,shutterColor:'#224433'};

test('appearance identity follows the building UUID across source revisions',()=>{
  assert.equal(appearanceKey(source),appearanceKey({...source,tile:{...source.tile,url:source.tile.url.replace('20260520','20270101')},part:2,feature:9}));
  assert.notEqual(appearanceKey(source),appearanceKey({...source,buildingId:undefined}));
  assert.deepEqual(validateAppearance({wallColor:'#AABBCC',shutters:false}),{wallColor:'#aabbcc',shutters:false});
  assert.deepEqual(validateAppearance({windowWidth:1.25}),{windowWidth:1.25},'Previous width multipliers remain readable');
  for(const windowSpacing of [0,1,2.75,20])assert.deepEqual(validateAppearance({windowSpacing}),{windowSpacing});
  for(const value of [null,[],{windowWidth:0},{windowWidth:1.41},{windowWidth:'1'},{shutters:1},{wallColor:'#fff'},{roofColor:null},{triangle:1}])assert.throws(()=>validateAppearance(value));
  for(const value of [{windowWidthRatio:0},{windowWidthRatio:1.01},{windowWidthRatio:'0.5'},{windowSpacing:-1},{windowSpacing:0.5},{windowSpacing:21},{windowSpacing:'2'}])assert.throws(()=>validateAppearance(value));
  for(const windowHeightRatio of [0.1,0.5,1])assert.deepEqual(validateAppearance({windowHeightRatio}),{windowHeightRatio});
  for(const windowHeightRatio of [0,1.01,-1,'0.5',null])assert.throws(()=>validateAppearance({windowHeightRatio}));
  assert.deepEqual(validateAppearance({windows:false}),{windows:false});
  for(const windows of ['false',0,null])assert.throws(()=>validateAppearance({windows}));
});

for(const cloud of [false,true])test(`appearance save, review and reset need no layout or assets (${cloud?'cloud':'disk'})`,async()=>{
  await mkdir('.local',{recursive:true});const directory=await mkdtemp(path.resolve('.local/appearance-test-'));
  const files=new Map(),objects=new Map();
  const storage=cloud?createCloudStorage({get:async k=>files.get(k),put:async(k,v)=>files.set(k,v),delete:async k=>files.delete(k),list:async({prefix})=>new Map([...files].filter(([k])=>k.startsWith(prefix)))},{get:async k=>objects.has(k)?{arrayBuffer:async()=>objects.get(k)}:null,put:async(k,v)=>objects.set(k,Buffer.from(v)),delete:async k=>objects.delete(k)}):undefined;
  const start=()=>createHouseStore(cloud?'/textures':directory,{ownerKey:'test-key',...(storage?{storage}:{})});
  let handler=start(),cookie='';
  async function send(route='',data,owner=false){
    const response=await callHouseStore(handler,new Request('http://localhost/api/house-textures'+route,{...(data===undefined?{}:{method:'POST',body:JSON.stringify(data)}),headers:{...(data===undefined?{}:{'Content-Type':'application/json'}),...(owner?{Cookie:cookie}:{})}}));
    if(response.headers.get('set-cookie'))cookie=response.headers.get('set-cookie').split(';')[0];
    return {status:response.status,body:await response.json()};
  }
  for(const [route,data] of [['/prepare',{source}],['/photos',{source,image:'x'}],[`/${id}/layout`,{source}],[`/${id}/save`,{source,colors:{},baseRevision:0}]])assert.equal((await send(route,data)).status,410);
  for(const appearance of [null,[],{windowWidth:9},{unknown:true}])assert.equal((await send(`/${id}/save`,{source,baseRevision:0,appearance})).status,400);
  assert.equal((await send(`/${id}/save`,{source,baseRevision:0,appearance:settings,atlas:'x'})).status,400);
  let saved=await send(`/${id}/save`,{source,baseRevision:0,appearance:settings});assert.equal(saved.status,200);assert.equal(saved.body.house,null);assert.equal(saved.body.atlas,null);
  assert.deepEqual(saved.body.appearance,settings);assert.equal((await send()).body[0].appearance,true);
  assert.equal((await send(`/${id}/save`,{source,baseRevision:0,appearance:{}})).status,409);
  assert.equal((await send(`/${id}/publish`,{baseRevision:1,revision:1})).status,403);
  await send('/owner/login',{key:'test-key'});
  assert.equal((await send(`/${id}/publish`,{baseRevision:1,revision:1},true)).status,200);
  await send(`/${id}/save`,{source,baseRevision:1,appearance:{}});
  assert.deepEqual((await send(`/${id}?slot=rendered`)).body.appearance,settings);
  assert.deepEqual((await send(`/${id}`)).body.appearance,{});
  assert.deepEqual((await send(`/${id}/discard`,{baseRevision:2,revision:2},true)).body.appearance,settings);
  // Reloading the storage adapter must retain the settings and conflict revision.
  handler=start();assert.deepEqual((await send(`/${id}`)).body.appearance,settings);
  assert.equal((await send(`/${id}`)).body.latest,3);
  if(cloud)assert.equal(objects.size,0);else assert.deepEqual((await readdir(directory)).sort(),[`${id}.json`,'index.json'].sort());
});
