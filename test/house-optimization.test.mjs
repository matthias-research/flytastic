import test from 'node:test';
import assert from 'node:assert/strict';
import {optimizeHouse} from '../lib/house-optimize.mjs';
import {prepareHouse,geometrySignature,faceToAtlas,atlasToFace,faceSignature,remapFaceEdits,frameCorners} from '../public/house-geometry.js';
import {validateAtlasLayout} from '../public/house-atlas-layout.js';

test('xatlas preparation removes duplicates, keeps exposed walls sharp, and preserves editable faces',async()=>{
  const p=[[0,0,0],[12,0,0],[12,10,0],[0,10,0],[0,0,8],[12,0,8],[12,10,8],[0,10,8]].map(([x,y,z])=>[6378137+z,x,y]);
  const faces=[[[0,1,5],[0,5,4]],[[2,3,7],[2,7,6]],[[1,2,6],[1,6,5]],[[3,0,4],[3,4,7]],[[0,3,2],[0,2,1]],[[4,5,6],[4,6,7]]];
  const triangles=faces.flatMap((f,i)=>f.map(ids=>({points:ids.map(j=>p[j]),color:i===5?[.5,.45,.4]:[.65,.63,.58]}))),duplicated=triangles.flatMap(t=>[t,t]);
  const previous=prepareHouse(duplicated),house=await optimizeHouse(duplicated,{budgetMs:1000});
  assert.equal(house.version,3);assert.equal(house.mesh.length,12);assert.equal(house.optimization.removedDuplicates,12);assert.equal(house.faces.length,6);
  assert.equal(house.optimization.packingMode,'heuristic');
  assert.equal(geometrySignature(previous),geometrySignature(house));assert.ok(house.faces.every(f=>f.boundary.length===4));
  assert.equal(house.faces.filter(f=>f.priority==='hidden').length,1,'Only the inaccessible floor gets a low-detail island');
  assert.equal(house.faces.filter(f=>f.priority==='wall').length,4);
  assert.ok(validateAtlasLayout(house,{gutter:3}).coverage>.4);
  for(const f of house.faces)for(const p of [[0,0],[f.width,f.height],[f.width*.3,f.height*.7]])atlasToFace(f,faceToAtlas(f,p)).forEach((v,i)=>assert.ok(Math.abs(v-p[i])<1e-7));
  const face=previous.faces[0],edits={[face.id]:{image:'/original.png',handles:[[10,10],[500,10],[500,400],[10,400]],author:'Owner'}},mapped=remapFaceEdits(previous,house,edits),target=house.faces.find(f=>faceSignature(house,f)===faceSignature(previous,face));
  assert.equal(mapped[target.id].image,'/original.png');assert.equal(mapped[target.id].handles.length,frameCorners(target).length);
  const broken=structuredClone(house);broken.faces[1].atlasTransform=broken.faces[0].atlasTransform;assert.throws(()=>validateAtlasLayout(broken),/overlap/);
});
