import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {gzipSync,gunzipSync} from 'node:zlib';
import {setTimeout} from 'node:timers/promises';
import {roofMetadata,numberPositions,createAddressCache,createAddressSpatialIndex,pickAddressRoof,createHouseNumbers} from '../public/house-numbers.js';
import {wgsToSwiss} from '../public/swiss-coordinates.js';

function roof(overrides={}){
  const data={EGID:1346337,Longitude:7.856,Latitude:46.686,DACH_MAX:580,...overrides};
  return roofMetadata({getProperty:key=>data[key]});
}

test('only georeferenced roofs with valid federal building IDs qualify',()=>{
  assert.deepEqual(roof({EGID:'1346337'}),{egid:1346337,longitude:7.856,latitude:46.686,height:580,key:'63-17'});
  for(const invalid of [{EGID:null},{EGID:0},{EGID:'unknown'},{EGID:1.5},{DACH_MAX:undefined},{Latitude:0},{Longitude:NaN}]){
    assert.equal(roof(invalid),undefined);
  }
  assert.deepEqual(numberPositions(roof(),undefined),[]);
  assert.deepEqual(numberPositions(roof(),[null,['1',undefined,0]]),[]);
  assert.deepEqual(numberPositions(roof(),'22a'),[{number:'22a',longitude:7.856,latitude:46.686}]);
});

test('the Swiss cache preserves separate entrances on both sides of a tile boundary',async()=>{
  const load=async key=>JSON.parse(gunzipSync(await readFile(new URL('../public/house-numbers/'+key+'.gz',import.meta.url))));
  const north=await load('63-17'),south=await load('63-16');
  assert.equal(north[1346337][0][0],'22');
  const entrances=north[190590471];
  assert.deepEqual(entrances,south[190590471]);
  const positions=numberPositions(roof(),entrances);
  assert.deepEqual(positions.map(p=>p.number),['6a','6b','6c','6d','6e']);
  for(const [i,p] of positions.entries()){
    assert.deepEqual(wgsToSwiss(p.longitude,p.latitude).slice(0,2).map(Math.round),entrances[i].slice(1));
  }
});

async function settled(tile){
  for(let i=0;i<100&&!tile.data&&!tile.error;i++)await setTimeout(10);
  assert.ok(tile.data||tile.error);
}

test('nearby houses share a request, whether the host decompresses the tile or not',async t=>{
  const data={'1346337':'22'},json=JSON.stringify(data);
  const fetch=t.mock.method(globalThis,'fetch',async url=>new Response(url.endsWith('63-17.gz')?gzipSync(json):json));
  const cache=createAddressCache(),first=cache.get('63-17',0);
  assert.equal(cache.get('63-17',1),first);
  const second=cache.get('63-16',1);
  await Promise.all([settled(first),settled(second)]);
  assert.deepEqual(first.data,data);
  assert.deepEqual(second.data,data);
  assert.equal(fetch.mock.callCount(),2);
  cache.dispose();
  assert.ok(fetch.mock.calls.every(call=>call.arguments[1].signal.aborted));
});

test('an unavailable address tile backs off and then retries',async t=>{
  t.mock.method(console,'warn',()=>{});
  const fetch=t.mock.method(globalThis,'fetch',async()=>new Response(null,{status:503}));
  const cache=createAddressCache(),failed=cache.get('63-17',0);
  await settled(failed);
  assert.equal(failed.error,'HTTP 503');
  assert.equal(cache.get('63-17',failed.retryAt-1),failed);
  assert.notEqual(cache.get('63-17',failed.retryAt),failed);
  assert.equal(fetch.mock.callCount(),2);
  cache.dispose();
});


test('spatial address lookup retains single entrances and distinct entrances of one building',()=>{
  const index=createAddressSpatialIndex({
    1:[['7',699999,239999]],2:[['8',700010,240000],['8a',700050,240000]],
    3:'old tile',4:[['invalid',null,0]],5:[['far',710000,240000]],
  });
  assert.deepEqual(index.near(700000,240000,60).map(a=>[a.egid,a.number]).sort(),[[1,'7'],[2,'8'],[2,'8a']]);
  assert.equal(index.near(700000,240000,5).length,1);
});

test('single entrance coordinate records preserve the existing model-centre placement',()=>{
  assert.deepEqual(numberPositions(roof(),[['22a',631000,170000]]),[{number:'22a',longitude:7.856,latitude:46.686}]);
});

test('legacy address fallback requires a hit on a loaded building, respects known EGIDs and uses the actual roof height',async()=>{
  const C=await import('cesium'),part={},parts=new Set([part]),excluded={};
  const properties={Longitude:8.723,Latitude:47.24};
  const feature={content:part,getProperty:key=>properties[key]};
  const address={egid:76920,number:'20',longitude:8.723,latitude:47.24,key:'76920/0'};
  let hit={object:feature,position:C.Cartesian3.fromDegrees(8.723,47.24,430)};
  const scene={pickFromRay(ray,objects,width){assert.ok(ray.direction.z<0);assert.deepEqual(objects,[excluded]);assert.equal(width,.1);return hit;}};
  const candidate=pickAddressRoof(C,scene,parts,excluded,address);
  assert.equal(candidate.feature,feature);assert.equal(candidate.egid,76920);
  assert.ok(Math.abs(C.Cartographic.fromCartesian(candidate.point).height-432)<.001);
  properties.EGID=123;assert.equal(pickAddressRoof(C,scene,parts,excluded,address),undefined);
  properties.EGID=76920;assert.ok(pickAddressRoof(C,scene,parts,excluded,address));
  properties.DACH_MAX=430;assert.equal(pickAddressRoof(C,scene,parts,excluded,address),undefined,'Modern matching remains authoritative');
  delete properties.DACH_MAX;
  assert.equal(pickAddressRoof(C,scene,new Set(),excluded,address),undefined,'Trees, terrain and unloaded parts do not qualify');
  hit=undefined;assert.equal(pickAddressRoof(C,scene,parts,excluded,address),undefined);
});

test('legacy entrance misses stop raycasting until visible building parts change',async t=>{
  const C=await import('cesium'),longitude=8.723,latitude=47.24;
  const [x,y]=wgsToSwiss(longitude,latitude);
  const properties={Longitude:longitude,Latitude:latitude};
  const part=()=>({featuresLength:1,getFeature:()=>({getProperty:k=>properties[k]})});
  const camera={positionWC:C.Cartesian3.fromDegrees(longitude,latitude,550)};
  let rays=0;
  const scene={primitives:{add:()=>({}),remove(){}},pickFromRay(){rays++;}};
  const data=Object.fromEntries(Array.from({length:5},(_,i)=>[i+1,[[String(i),x+i,y]]]));
  t.mock.method(globalThis,'fetch',async()=>Response.json(data));
  const loaded=Promise.withResolvers();
  const layer=createHouseNumbers({...C,LabelCollection:class{}},{scene,camera},{wake:loaded.resolve,wakeAt(){}});
  t.after(()=>layer.dispose());
  const first=part(),update=(now,p=first)=>layer.update(now,new Set([p]),300);
  update(0);await loaded.promise;
  update(200);assert.equal(rays,4);
  update(250);assert.equal(rays,4);
  update(400);assert.equal(rays,5);
  update(5000);update(10000);assert.equal(rays,5,'A stable view should not poll missed entrances');
  update(11000,part());assert.equal(rays,9,'Replacing a tile with the same part count invalidates misses');
});
