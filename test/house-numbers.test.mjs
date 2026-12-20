import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {gzipSync,gunzipSync} from 'node:zlib';
import {setTimeout} from 'node:timers/promises';
import {roofMetadata,numberPositions,createAddressCache} from '../public/house-numbers.js';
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
  assert.equal(north[1346337],'22');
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
