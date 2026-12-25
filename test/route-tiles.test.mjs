import test from 'node:test';
import assert from 'node:assert/strict';
import {gzipSync} from 'node:zlib';
import {selectRouteTiles,createRouteTileStore} from '../public/route-tiles.js';
const index={format:'flytastic-route-index-v1',step:.1,tiles:{
  '80-470':{file:'a.gz',layers:['primary','cycle']},
  '81-470':{file:'b.gz',layers:['primary']},
  '82-470':{file:'c.gz',layers:['pistes']},
  '95-460':{file:'d.gz',layers:['primary']},
}};
const view={longitude:8.1,latitude:47.05,height:100};
const response=ways=>new Response(gzipSync(JSON.stringify({format:'flytastic-ways-v1',ways})));
const tick=()=>new Promise(resolve=>setTimeout(resolve,10));
async function settled(store,position=view,layers=['primary']){
  for(let i=0;i<100;i++){store.update(position,layers);await tick();store.update(position,layers);if(!store.state.loading)return;}
  assert.fail('Route store did not settle');
}
test('route selection filters geography and layers and bounds the tile budget',()=>{
  assert.deepEqual(selectRouteTiles(index,view,['cycle']),['80-470']);
  assert.equal(selectRouteTiles(index,view,['primary'],1).length,1);
  assert.ok(!selectRouteTiles(index,view,['primary']).includes('95-460'));
});
test('route store decodes gzip, deduplicates border ways, reuses cache and evicts distant geometry',async()=>{
  const requests=[];
  const store=createRouteTileStore(async url=>{
    requests.push(url);
    if(url.endsWith('index.json'))return Response.json(index);
    return response([{id:1,tags:{highway:'primary'},layers:['primary'],coordinates:[8,47,8.1,47.1]}]);
  });
  await settled(store);
  assert.equal(store.state.ways.length,1);
  assert.equal(requests.length,3);
  const revision=store.state.revision;
  await settled(store);assert.equal(requests.length,3);assert.equal(store.state.revision,revision);
  await settled(store,{...view,longitude:8.11});
  assert.equal(store.state.revision,revision,'Changing tile priority without changing coverage must not rebuild geometry');
  await settled(store,{longitude:9.55,latitude:46.05},['primary']);
  assert.equal(requests.length,4);
  await settled(store,{longitude:2,latitude:40},['primary']);
  assert.deepEqual(store.state.ways,[]);
  store.clear();assert.equal(store.state.loading,false);
});
test('a failed tile is reported and can be retried without reloading the index',async()=>{
  let fail=true;
  const store=createRouteTileStore(async url=>url.endsWith('index.json')?Response.json(index):fail?new Response('',{status:503}):response([{id:3}]));
  await settled(store);assert.match(store.state.error,/503/);
  fail=false;store.retry();await settled(store);assert.equal(store.state.error,'');assert.equal(store.state.ways.length,1);
  store.clear();
});
test('turning layers off aborts outstanding downloads and ignores late results',async()=>{
  let signal,release;
  const store=createRouteTileStore(async(url,options)=>{
    if(url.endsWith('index.json'))return Response.json(index);
    signal=options.signal;await new Promise(resolve=>{release=resolve;});return response([{id:2}]);
  });
  store.update(view,['cycle']);await tick();store.update(view,['cycle']);
  assert.ok(signal);store.clear();assert.ok(signal.aborted);release();await tick();assert.deepEqual(store.state.ways,[]);
});
