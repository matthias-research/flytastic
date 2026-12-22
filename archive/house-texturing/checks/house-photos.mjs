import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,mkdir} from 'node:fs/promises';
import path from 'node:path';
import {createHouseStore} from '../lib/house-store.mjs';
import {callHouseStore} from '../../../cloudflare/http-adapter.mjs';
import {createCloudStorage} from '../cloudflare/storage.mjs';

const source={tile:{url:'https://3d.geo.admin.ch/ch.swisstopo.swissbuildings3d.3d/v1/20260520/demo.b3dm',frame:[1,0,0,0,0,1,0,0,0,0,1,0,0,0,0,1]},part:0,feature:0};
const image='data:image/jpeg;base64,'+Buffer.from([255,216,255,192,0,17,8,1,0,2,0,3,1,17,0,2,17,0,3,17,0,255,217]).toString('base64');

for(const cloud of [false,true])test(`shared house photos persist independently of textures (${cloud?'Cloudflare storage':'local disk'})`,async()=>{
  await mkdir('.local',{recursive:true});
  const directory=cloud?'/textures':await mkdtemp(path.resolve('.local/house-photos-test-'));
  const files=new Map(),objects=new Map();
  const storage=cloud?createCloudStorage({get:async k=>files.get(k),put:async(k,v)=>files.set(k,v),delete:async k=>files.delete(k),list:async({prefix})=>new Map([...files].filter(([k])=>k.startsWith(prefix)))},{
    get:async k=>objects.has(k)?{arrayBuffer:async()=>objects.get(k)}:null,
    put:async(k,v)=>objects.set(k,Buffer.from(v)),delete:async k=>objects.delete(k),
  }):undefined;
  const start=()=>createHouseStore(directory,{ownerKey:'photo-test-key',legacyEditing:true,...(storage?{storage}:{})});
  let handler=start();
  const send=(route,method='GET',data,headers={})=>callHouseStore(handler,new Request('http://localhost/api/house-textures'+route,{method,headers:{...(data?{'Content-Type':'application/json'}:{}),...headers},...(data?{body:JSON.stringify(data)}:{})}));
  const list=s=>'/photos?source='+encodeURIComponent(JSON.stringify(s));
  assert.deepEqual(await(await send(list(source))).json(),[]);
  assert.equal((await send('/photos','POST',{source,image},{Origin:'https://attacker.example'})).status,403);
  assert.equal((await send('/photos','POST',{source:{},image})).status,400);
  assert.equal((await send('/photos','POST',{source,image:'data:image/jpeg;base64,AAAA'})).status,400);
  const response=await send('/photos','POST',{source,image});assert.equal(response.status,201);
  const photo=await response.json();
  assert.deepEqual(await(await send('')).json(),[],'Photo upload does not create a texture');
  assert.deepEqual(await(await send(list({...source,feature:1}))).json(),[],'Photos belong to a particular house');
  handler=start();
  assert.equal((await(await send(list(source))).json())[0].id,photo.id,'Photo survives restart and texture asset cleanup');
  const fetched=await send(photo.url.replace('/api/house-textures',''));assert.equal(fetched.headers.get('content-type'),'image/jpeg');
  assert.equal(fetched.headers.get('cache-control'),'no-store');assert.deepEqual(Buffer.from(await fetched.arrayBuffer()),Buffer.from(image.split(',')[1],'base64'));
  const uuid='12345678-1234-1234-1234-123456789abc';
  assert.equal((await send('/photos','POST',{source:{...source,buildingId:uuid},image})).status,201);
  assert.equal((await(await send(list({...source,feature:8,buildingId:uuid}))).json()).length,1,'Building UUID keeps photos associated across source revisions');
  assert.equal((await send(photo.url.replace('/api/house-textures',''),'DELETE',{})).status,200,'Anonymous deletion is allowed');
  assert.equal((await send(photo.url.replace('/api/house-textures',''))).status,404);
  assert.deepEqual(await(await send(list(source))).json(),[]);
  if(cloud)assert.equal(objects.size,1,'Deleted source file is removed from R2');
});
