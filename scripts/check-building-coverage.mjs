// Verify the compact Gossau index against the two pinned swisstopo manifests.
// Pass --print to regenerate the rows when reviewing a new publication.
import assert from 'node:assert/strict';
import {buildingTileset,regionsOverlap,supplementalBuildings} from '../public/near-detail-policy.js';

const patch=supplementalBuildings(),bounds=patch.boundingVolume.region;
const selected=patch.children.flatMap(row=>row.children);
const publication=new URL('../../tileset.json',selected[0].content.uri);
const sample=selected[0].boundingVolume.region;
const dx=sample[2]-sample[0],dy=sample[3]-sample[1];
const width=Math.round((bounds[2]-bounds[0])/dx),height=Math.round((bounds[3]-bounds[1])/dy);

async function readIndex(source){
  const visited=new Set(),tiles=new Map();
  async function load(url){
    if(visited.has(url))return;
    visited.add(url);
    const response=await fetch(url,{signal:AbortSignal.timeout(30000)});
    assert.ok(response.ok,`${response.status} for ${url}`);
    const {asset,root}=await response.json();
    assert.equal(asset.gltfUpAxis??'Y','Y');
    async function visit(tile){
      const region=tile.boundingVolume.region;
      if(!regionsOverlap(region,bounds))return;
      assert.ok(!tile.transform,'Review transformed tiles before updating the index');
      if(tile.content){
        const target=new URL(tile.content.uri||tile.content.url,url);
        assert.equal(target.origin,'https://3d.geo.admin.ch');
        if(target.pathname.endsWith('.json'))await load(target.href);
        else tiles.set(target.href,region);
      }
      for(const child of tile.children||[])await visit(child);
    }
    await visit(root);
  }
  await load(source.href);
  return tiles;
}

const original=[...(await readIndex(new URL(buildingTileset))).values()];
assert.ok(original.length,'No original tiles found around the gap');
const newer=await readIndex(publication);
const rows=Array.from({length:height},()=>Array(width).fill('.'));
const missing=new Map();
for(const [url,region] of newer){
  const x=Math.round((region[0]-bounds[0])/dx),y=Math.round((bounds[3]-region[3])/dy);
  if(x<0||x>=width||y<0||y>=height||original.some(r=>regionsOverlap(r,region)))continue;
  rows[y][x]='#';
  missing.set(url,region);
}
if(process.argv.includes('--print'))for(const row of rows)console.log(`  '${row.join('')}',`);
for(const tile of selected){
  const url=tile.content.uri,published=missing.get(url);
  assert.ok(published,`Missing or overlapping tile: ${url}`);
  const region=tile.boundingVolume.region;
  assert.ok(published.slice(0,4).every((v,i)=>Math.abs(v-region[i])<1e-12),url);
  assert.ok(published[4]>=region[4]&&published[5]<=region[5],url);
  missing.delete(url);
}
assert.equal(missing.size,0,'Some disjoint tiles are missing. Run with --print to inspect the rows.');
console.log(`Verified ${selected.length} supplemental building tiles against both swisstopo publications.`);
