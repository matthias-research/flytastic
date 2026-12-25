import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {osmLayer,osmLayers,osmSettings} from '../public/osm.js';

test('Interlaken classifies roads, paths, rail and tunnels without double drawing',()=>{
  assert.equal(osmLayer({highway:'trunk_link'}),'motorway');
  assert.equal(osmLayer({highway:'primary',bridge:'yes'}),'primary');
  assert.equal(osmLayer({highway:'tertiary_link'}),'secondary');
  assert.equal(osmLayer({highway:'residential',tunnel:'no'}),'local');
  assert.equal(osmLayer({highway:'path'}),'trails');
  assert.equal(osmLayer({highway:'track',sac_scale:'hiking'}),'trails');
  assert.equal(osmLayer({railway:'narrow_gauge'}),'rail');
  assert.equal(osmLayer({railway:'rail',tunnel:'yes'}),'tunnels');
  assert.equal(osmLayer({highway:'primary',tunnel:'yes'}),'tunnels');
  for(const tags of [{highway:'footway',footway:'sidewalk'},{highway:'track'},{highway:'path',foot:'no'},
    {highway:'path',access:'private'},{highway:'residential',area:'yes'},{railway:'abandoned'}])
    assert.equal(osmLayer(tags),undefined);
});

test('OSM is opt-in, ignores unknown groups and clamps opacity',()=>{
  const settings=value=>osmSettings(new URLSearchParams(value));
  assert.deepEqual(settings(''),{layers:[],opacity:85});
  assert.deepEqual(settings('osm=rail,rail,unknown&osmOpacity=0'),{layers:['rail'],opacity:0});
  assert.deepEqual(settings('osm=all&osmOpacity=300'),{layers:osmLayers.map(l=>l.id),opacity:100});
  assert.equal(settings('osmOpacity=invalid').opacity,85);
  assert.equal(settings('osmOpacity=-10').opacity,0);
});

test('local Interlaken data has source information and drawable geometry for every group',async()=>{
  const {format,ways,source}=JSON.parse(await readFile(new URL('../public/overlays/interlaken.json',import.meta.url),'utf8'));
  assert.equal(format,'flytastic-ways-v1');
  assert.equal(source.license,'ODbL-1.0');
  assert.match(source.query,/out tags geom/);
  assert.equal(new Set(ways.map(w=>w.id)).size,ways.length);
  const counts=new Map(osmLayers.filter(l=>!['cycle','pistes'].includes(l.id)).map(l=>[l.id,0]));
  for(const {coordinates,tags} of ways){
    assert.ok(coordinates.length>=4&&coordinates.length%2===0);
    assert.ok(coordinates.every((v,i)=>Number.isFinite(v)&&(i%2?v>46&&v<47:v>7&&v<9)));
    const layer=osmLayer(tags);
    if(layer)counts.set(layer,counts.get(layer)+1);
  }
  assert.ok([...counts.values()].every(n=>n>0));
  assert.ok([...counts.values()].reduce((sum,n)=>sum+n)>3000);
});
