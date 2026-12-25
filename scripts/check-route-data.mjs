import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {gunzipSync} from 'node:zlib';
import {createHash} from 'node:crypto';
import {osmLayers} from '../public/osm.js';
const root=new URL('../public/overlays/routes/',import.meta.url);
const index=JSON.parse(await readFile(new URL('index.json',root),'utf8'));
assert.equal(index.format,'flytastic-route-index-v1');assert.equal(index.source.license,'ODbL-1.0');
assert.ok(index.source.sourceBaseVersion);assert.match(index.source.sha256,/^[a-f0-9]{64}$/);
const counts=Object.fromEntries(osmLayers.map(({id})=>[id,0])),seen=new Set();let bytes=0,maxTile=0;
for(const [key,tile] of Object.entries(index.tiles)){
  const buffer=await readFile(new URL(tile.file,root));
  assert.equal(buffer.length,tile.bytes);assert.ok(buffer.length<25*1024*1024,'Tile fits static asset size limit');
  assert.ok(tile.file.includes(createHash('sha256').update(buffer).digest('hex').slice(0,16)));
  const data=JSON.parse(gunzipSync(buffer));assert.equal(data.format,'flytastic-ways-v1');assert.equal(data.ways.length,tile.count);
  const local=new Set(),layers=new Set();
  for(const way of data.ways){
    assert.ok(Number.isSafeInteger(way.id)&&way.id>0);assert.ok(!local.has(way.id));local.add(way.id);
    assert.ok(way.coordinates.length>=4&&way.coordinates.length%2===0);
    assert.ok(way.coordinates.every((v,i)=>Number.isFinite(v)&&Math.abs(v)<=(i%2?90:180)));
    assert.ok(way.tags&&way.layers.length>0);
    for(const id of way.layers){assert.ok(Object.hasOwn(counts,id));layers.add(id);if(!seen.has(way.id))counts[id]++;}
    seen.add(way.id);
  }
  assert.deepEqual([...layers].sort(),tile.layers);bytes+=buffer.length;maxTile=Math.max(maxTile,buffer.length);
}
assert.equal(seen.size,index.count);assert.deepEqual(counts,index.counts);
for(const count of Object.values(counts))assert.ok(count>0);
// Check different Swiss regions, not just a large count near one city.
for(const [name,lon,lat] of [['Geneva',6.14,46.20],['Basel',7.59,47.56],['Zurich',8.54,47.37],['Lugano',8.95,46.00],['St Gallen',9.38,47.42],['Zermatt',7.75,46.02],['Chur',9.53,46.85]]){
  const tile=index.tiles[`${Math.floor(lon*10)}-${Math.floor(lat*10)}`];assert.ok(tile?.layers.includes('local'),name);
}
console.log(JSON.stringify({ways:seen.size,counts,tiles:Object.keys(index.tiles).length,bytes,maxTile,snapshot:index.source.sourceBaseVersion},null,2));
