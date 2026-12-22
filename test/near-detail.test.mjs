import test from 'node:test';
import assert from 'node:assert/strict';
import {DETAIL,flightDetailRadius,detailNear,regionDistance,identity,multiply,transform,supplementalBuildings,completeTileCoverage} from '../public/near-detail-policy.js';
import {walkRegion} from '../public/walk-surface.js';
import {wgsToSwiss} from '../public/swiss-coordinates.js';
import {treeSamples,absoluteTreeModels,buildingSamples,resolveBuildingSource} from '../public/near-detail-models.js';
import {createNearDetail} from '../public/near-detail.js';

test('flight radius defaults to 800 metres and bounds saved settings to the GUI range',()=>{
  assert.equal(flightDetailRadius(null),800);assert.equal(flightDetailRadius('invalid'),800);
  assert.equal(flightDetailRadius('1640'),1600);assert.equal(flightDetailRadius(-100),200);assert.equal(flightDetailRadius(9000),5000);
});

test('Gossau ZH has real building tiles for the town center and walk surfaces',()=>{
  const lon=8.760214,lat=47.305983;
  const leaves=supplementalBuildings().children.flatMap(row=>row.children);
  const tiles=leaves.map(({content,boundingVolume})=>({url:content.uri,boundingVolume}));
  assert.equal(new Set(tiles.map(t=>t.url)).size,tiles.length);
  const center=tiles.filter(t=>regionDistance(t.boundingVolume.region,lon*Math.PI/180,lat*Math.PI/180)===0);
  assert.equal(center.length,1);
  assert.ok(center[0].url.endsWith('/20261116/sb3_0/11/1468/1536.b3dm'));
  for(const cell of [.25,1,2]){
    const region=walkRegion(...wgsToSwiss(lon,lat).slice(0,2),cell);
    const {groups}=completeTileCoverage(tiles,[region]);
    assert.equal(groups[0].error,'');
    assert.ok(groups[0].urls.includes(center[0].url));
  }
});

test('detail uses ground clearance, hysteresis and bounded geographic distance',()=>{
  assert.equal(detailNear(4000-3700,false),true);
  assert.equal(detailNear(500,false),false);assert.equal(detailNear(500,true),true);
  assert.equal(detailNear(DETAIL.exit,true),false);assert.equal(detailNear(undefined,true),false);
  assert.equal(regionDistance([.1,.8,.2,.9],.15,.85),0);
  assert.ok(regionDistance([.1,.8,.2,.9],.2001,.85)>400);
  const a=identity(),b=identity();a[12]=10;b[13]=20;
  assert.deepEqual(transform(multiply(a,b),[1,2,3]),[11,22,3]);
});
function treeTile() {
  const table=new TextEncoder().encode(JSON.stringify({INSTANCES_LENGTH:1,POSITION:{byteOffset:0}})),ft=Math.ceil(table.length/8)*8;
  const uri=new TextEncoder().encode('../model/tree.gltf'),buffer=new ArrayBuffer(32+ft+12+uri.length),view=new DataView(buffer);
  new Uint8Array(buffer).set(new TextEncoder().encode('i3dm'));view.setUint32(4,1,true);view.setUint32(8,buffer.byteLength,true);view.setUint32(12,ft,true);view.setUint32(16,12,true);
  new Uint8Array(buffer,32,ft).fill(32);new Uint8Array(buffer,32,table.length).set(table);view.setFloat32(32+ft,6378137,true);new Uint8Array(buffer,32+ft+12).set(uri);
  return buffer;
}
test('tree sampling preserves instance positions and Blob tiles retain external model URLs',()=>{
  const source=treeTile(),samples=treeSamples(source,identity());assert.deepEqual(samples,[[[{point:[0,0],weight:1}]]]);
  const rewritten=absoluteTreeModels(source,'https://3d.geo.admin.ch/trees/tiles/1.i3dm');
  assert.deepEqual(treeSamples(rewritten,identity()),samples);
  assert.ok(new TextDecoder().decode(rewritten).includes('https://3d.geo.admin.ch/trees/model/tree.gltf'));
  const invalid=source.slice(0);new DataView(invalid).setUint32(8,1,true);assert.throws(()=>treeSamples(invalid,identity()),/Invalid/);
});
function houseTile({uuid,color=[.8,.2,.2,1]}={}) {
  const binary=new ArrayBuffer(56),view=new DataView(binary);
  [0,0,0, 12,0,0, 0,12,0].forEach((x,i)=>view.setFloat32(i*4,x,true));
  [0,1,2].forEach((x,i)=>view.setUint16(48+i*2,x,true));
  const gltf={asset:{version:'2.0'},buffers:[{byteLength:56}],bufferViews:[{buffer:0,byteOffset:0,byteLength:36},{buffer:0,byteOffset:36,byteLength:12},{buffer:0,byteOffset:48,byteLength:6}],
    accessors:[{bufferView:0,type:'VEC3',componentType:5126,count:3},{bufferView:1,type:'SCALAR',componentType:5126,count:3},{bufferView:2,type:'SCALAR',componentType:5123,count:3}],
    materials:[{pbrMetallicRoughness:{baseColorFactor:color}}],meshes:[{primitives:[{attributes:{POSITION:0,_BATCHID:1},indices:2,material:0}]}],
    nodes:[{mesh:0}],scenes:[{nodes:[0]}],scene:0};
  const encoded=new TextEncoder().encode(JSON.stringify(gltf)),jl=Math.ceil(encoded.length/4)*4,glb=new ArrayBuffer(28+jl+56),g=new DataView(glb);
  g.setUint32(0,0x46546c67,true);g.setUint32(4,2,true);g.setUint32(8,glb.byteLength,true);g.setUint32(12,jl,true);g.setUint32(16,0x4e4f534a,true);
  new Uint8Array(glb,20,jl).fill(32);new Uint8Array(glb,20,encoded.length).set(encoded);g.setUint32(20+jl,56,true);g.setUint32(24+jl,0x004e4942,true);new Uint8Array(glb,28+jl).set(new Uint8Array(binary));
  const ft=new TextEncoder().encode(JSON.stringify({BATCH_LENGTH:1,RTC_CENTER:[6378137,0,0]})),fl=Math.ceil(ft.length/8)*8;
  const bt=new TextEncoder().encode(JSON.stringify(uuid?{UUID:[uuid]}:{})),bl=Math.ceil(bt.length/8)*8;
  const result=new ArrayBuffer(28+fl+bl+glb.byteLength),r=new DataView(result);new Uint8Array(result).set(new TextEncoder().encode('b3dm'));r.setUint32(4,1,true);r.setUint32(8,result.byteLength,true);r.setUint32(12,fl,true);r.setUint32(20,bl,true);
  new Uint8Array(result,28,fl).fill(32);new Uint8Array(result,28,ft.length).set(ft);new Uint8Array(result,28+fl,bl).fill(32);new Uint8Array(result,28+fl,bt.length).set(bt);new Uint8Array(result,28+fl+bl).set(new Uint8Array(glb));return result;
}
test('house color samples lie inside roof triangles and honor source up-axis/RTC placement',async()=>{
  const points=await buildingSamples(houseTile(),identity(),()=>{throw Error('Uncompressed fixture should not need Draco');},'Z');
  assert.equal(points.length,1);assert.equal(points[0][0].length,1);
  const sample=points[0][0][0];assert.equal(sample.weight,144);assert.ok(sample.point[0]>0&&sample.point[0]<.0001);assert.equal(sample.point[1],0);
});
test('extraction includes the roof and walls of one UUID and excludes a neighboring building',async()=>{
  const uuid='a5dbf073-1854-4841-a122-849e744be33c',parts=[houseTile({uuid:`{${uuid.toUpperCase()}}`}),houseTile({uuid,color:[.8,.8,.2,1]}),houseTile({uuid:'ff567245-2150-417d-9ff8-bc1f61e25c15'})];
  const buffer=new ArrayBuffer(16+parts.reduce((s,p)=>s+p.byteLength,0)),v=new DataView(buffer);new Uint8Array(buffer).set(new TextEncoder().encode('cmpt'));v.setUint32(4,1,true);v.setUint32(8,buffer.byteLength,true);v.setUint32(12,parts.length,true);
  let at=16;for(const part of parts){new Uint8Array(buffer,at,part.byteLength).set(new Uint8Array(part));at+=part.byteLength;}
  const source={tile:{url:'test.b3dm',frame:identity()},part:0,feature:0},roof=resolveBuildingSource(buffer,source),wall=resolveBuildingSource(buffer,{...source,part:1});
  assert.deepEqual(roof,wall);assert.equal(roof.members.length,2);
  const noDraco=()=>{throw Error('No Draco in fixture');},a=await buildingSamples(buffer,identity(),noDraco,'Z',{part:0,feature:0}),b=await buildingSamples(buffer,identity(),noDraco,'Z',{part:1,feature:0});
  assert.deepEqual(a,b);assert.equal(a.length,2);assert.notDeepEqual(a[0].color,a[1].color,'Both roof and wall materials included');
  const facades={url:source.tile.url,cached:false,parts:[]},cached={...facades,cached:true,parts:[]};
  const samples=await buildingSamples(buffer,identity(),noDraco,'Z',undefined,undefined,facades);
  assert.deepEqual(samples,await buildingSamples(buffer,identity(),noDraco,'Z'),'Roof sampling is unchanged');
  assert.deepEqual(facades.parts[0].pixels.slice(0,4),facades.parts[1].pixels.slice(0,4),'Split features share a facade style');
  await buildingSamples(buffer,identity(),noDraco,'Z',undefined,undefined,cached);
  assert.deepEqual(cached.parts,facades.parts,'Cached roofs still get the same wall layout');
  const scenery=await buildingSamples(buffer,identity(),noDraco,'Z',{part:1,feature:0,roofs:{'0:0':[12,34,56],'1:0':[130,116,104]}});
  assert.deepEqual(scenery.map(t=>t.roofColor),[[12,34,56],null]);
  assert.deepEqual(scenery.map(t=>t.color),a.map(t=>t.color),'Source signature colors remain unchanged');
});
test('runtime cleanup terminates the worker; high flight never starts detail work',()=>{
  const messages=[];let starts=0,terminated=0;
  const worker={postMessage:m=>messages.push(m),terminate:()=>terminated++};
  const camera={positionCartographic:{height:2000,longitude:.15,latitude:.85},frustum:{computeCullingVolume:()=>({})}};
  const viewer={camera,scene:{globe:{getHeight:()=>1000},primitives:{remove:()=>{throw Error('No primitives should exist');}}}};
  const layer=createNearDetail({},viewer,{workerFactory:()=>{starts++;return worker;},warmupFactory:()=>({frame(){},dispose(){}})});
  layer.frame(10);assert.equal(starts,0);assert.equal(layer.status.active,false);
  camera.positionCartographic.height=1300;layer.frame(20);assert.equal(starts,1);assert.equal(messages[0].type,'select');
  layer.dispose();assert.equal(terminated,1);assert.equal(layer.status.residentTiles,0);
  worker.onmessage({data:{type:'selection',id:messages[0].id,tiles:[{url:'stale'}]}});layer.frame(30);assert.equal(messages.length,1);
});

test('complete-cell discovery restarts when the same cached terrain region returns after looking away',()=>{
  const messages=[],worker={postMessage:m=>messages.push(m),terminate(){}};let selectionKey='cell';
  const terrain={get selectionKey(){return selectionKey;},regions:[{id:'cell',bounds:[0,0,1,1]}],setActive(){},setCoverage(){},updateReady(){}};
  const viewer={camera:{positionCartographic:{height:1300,longitude:.15,latitude:.85}},scene:{globe:{getHeight:()=>1000},primitives:{}}};
  const layer=createNearDetail({},viewer,{workerFactory:()=>worker,warmupFactory:()=>({frame(){},dispose(){}}),terrain});
  layer.frame(1);const first=messages.find(m=>m.type==='select');assert.ok(first);
  worker.onmessage({data:{type:'selection',id:first.id,tiles:[],groups:[]}});
  selectionKey='';layer.frame(20);selectionKey='cell';layer.frame(2000);
  assert.equal(messages.filter(m=>m.type==='select').length,2,'A previous discovery is not mistaken for retained geometry');layer.dispose();
});
