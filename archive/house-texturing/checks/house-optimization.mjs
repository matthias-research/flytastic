import test from 'node:test';
import assert from 'node:assert/strict';
import {optimizeHouse} from '../lib/house-optimize.mjs';
import {prepareHouse,geometrySignature,faceToAtlas,atlasToFace,faceSignature,remapFaceEdits,frameCorners} from '../public/house-geometry.js';
import {validateAtlasLayout} from '../public/house-atlas-layout.js';
import {compactHouse,expandHouse} from '../public/house-layout.js';
import {curvedHouse} from '../scripts/fixtures/curved-house.mjs';
import {overlappingRoof} from '../scripts/fixtures/overlapping-roof.mjs';

test('disconnected UV charts keep a valid indexed atlas without splitting editable faces',async()=>{
  // The centimetre grouping joins this source seam, but the UV weld correctly
  // keeps its distinct vertices. xatlas therefore returns two separate charts.
  const triangles=[[[0,0],[.2,0],[.2,.2]],[[.004,0],[.204,.2],[0,.2]],[[1,0],[2,0],[2,1]]]
    .map(t=>({points:t.map(([x,y])=>[6378137,x,y]),color:[.5,.5,.5]}));
  const previous=prepareHouse(triangles),house=await optimizeHouse(triangles,{budgetMs:0});
  assert.equal(house.optimization.packingMode,'connected-charts');
  assert.equal(house.version,4);
  assert.equal(geometrySignature(house),geometrySignature(previous));
  assert.equal(house.faces.length,2);
  assert.deepEqual(house.faces.map(f=>f.members),previous.faces.map(f=>f.members));
  assert.ok(validateAtlasLayout(house,{gutter:house.gutter}).coverage>0);
  for(const face of house.faces)for(const triangle of face.points)for(const point of triangle) {
    const mapped=faceToAtlas(face,point);
    assert.ok(mapped.every(v=>Number.isFinite(v)&&v>=0&&v<=house.size));
    atlasToFace(face,mapped).forEach((v,i)=>assert.ok(Math.abs(v-point[i])<1e-8));
  }
  const face=previous.faces[0],edits={[face.id]:{image:'/photo.jpg',handles:[[0,0],[200,0],[200,200],[0,200]]}};
  assert.equal(remapFaceEdits(previous,house,edits)[face.id].image,'/photo.jpg');
});

test('xatlas preparation removes duplicates, keeps exposed walls sharp, and preserves editable faces',async()=>{
  const p=[[0,0,0],[12,0,0],[12,10,0],[0,10,0],[0,0,8],[12,0,8],[12,10,8],[0,10,8]].map(([x,y,z])=>[6378137+z,x,y]);
  const faces=[[[0,1,5],[0,5,4]],[[2,3,7],[2,7,6]],[[1,2,6],[1,6,5]],[[3,0,4],[3,4,7]],[[0,3,2],[0,2,1]],[[4,5,6],[4,6,7]]];
  const triangles=faces.flatMap((f,i)=>f.map(ids=>({points:ids.map(j=>p[j]),color:i===5?[.5,.45,.4]:[.65,.63,.58]}))),duplicated=triangles.flatMap(t=>[t,t]);
  const previous=prepareHouse(duplicated),house=await optimizeHouse(duplicated,{budgetMs:1000});
  assert.equal(house.version,4);assert.equal(house.mesh.length,12);assert.equal(house.optimization.removedDuplicates,12);assert.equal(house.faces.length,6);
  assert.equal(house.optimization.packingMode,'connected-charts');
  assert.equal(geometrySignature(previous),geometrySignature(house));assert.ok(house.faces.every(f=>f.boundary.length===4));
  assert.equal(house.faces.filter(f=>f.priority==='hidden').length,1,'Only the inaccessible floor gets a low-detail island');
  assert.equal(house.faces.filter(f=>f.priority==='wall').length,4);
  assert.ok(validateAtlasLayout(house,{gutter:3}).coverage>.3);
  for(const f of house.faces)for(const t of f.points){const p=t[0].map((_,k)=>t.reduce((sum,p)=>sum+p[k],0)/3);atlasToFace(f,faceToAtlas(f,p)).forEach((v,i)=>assert.ok(Math.abs(v-p[i])<1e-7));}
  const face=previous.faces[0],edits={[face.id]:{image:'/original.png',handles:[[10,10],[500,10],[500,400],[10,400]],author:'Owner'}},mapped=remapFaceEdits(previous,house,edits),target=house.faces.find(f=>faceSignature(house,f)===faceSignature(previous,face));
  assert.equal(mapped[target.id].image,'/original.png');assert.equal(mapped[target.id].handles.length,frameCorners(target).length);
  const broken=structuredClone(house);broken.uvIndices[1]=broken.uvIndices[0];assert.throws(()=>validateAtlasLayout(broken),/overlap/);
});

test('a 5,000-triangle curved building shares UV vertices across thousands of editable faces',async()=>{
  const triangles=curvedHouse(),house=await optimizeHouse(triangles,{budgetMs:0});
  assert.equal(house.version,4);assert.ok(house.faces.length>800);assert.ok(house.mesh.length>5000);
  assert.ok(house.optimization.charts<house.faces.length/20,'Chart growth crosses the small planar facets of the curved roof');
  assert.ok(house.uvs.length<house.mesh.length,'Smooth connectivity shares UV vertices');
  assert.ok(house.uvs.length>house.optimization.sourceVertices,'Unwrapping still makes cuts where needed');
  assert.ok(validateAtlasLayout(house,{gutter:house.gutter}).coverage>.3);
  const owners=new Map();let shared=false;
  for(const face of house.faces)for(const member of face.members)for(const index of house.uvIndices[member]){
    if(owners.has(index)&&owners.get(index)!==face.id)shared=true;owners.set(index,face.id);
  }
  assert.equal(shared,true,'Editable face boundaries do not force UV seams');
  const layout=compactHouse(house),reloaded=expandHouse(JSON.parse(JSON.stringify(layout)),[...triangles].reverse());
  assert.equal(layout.mesh,undefined);assert.equal(layout.faces[0].atlasTriangles,undefined,'Do not persist duplicate UV triangles');
  assert.deepEqual(reloaded.uvs,house.uvs);assert.deepEqual(reloaded.uvIndices,house.uvIndices);assert.deepEqual(reloaded.uvCharts,house.uvCharts);
  for(const face of reloaded.faces)for(let i=0;i<face.members.length;i++){
    const point=face.points[i][0].map((_,k)=>face.points[i].reduce((sum,p)=>sum+p[k],0)/3);
    const uv=faceToAtlas(face,point),expected=face.atlasTriangles[i][0].map((_,k)=>face.atlasTriangles[i].reduce((sum,p)=>sum+p[k],0)/3);
    uv.forEach((v,k)=>assert.ok(Math.abs(v-expected[k])<1e-6));
    atlasToFace(face,uv).forEach((v,k)=>assert.ok(Math.abs(v-point[k])<1e-6));
  }
  assert.ok(validateAtlasLayout(reloaded,{gutter:reloaded.gutter}).coverage>.3);
});

test('overlapping source roof surfaces retain useful texture resolution',async()=>{
  const house=await optimizeHouse(overlappingRoof(),{budgetMs:0});
  assert.ok(house.optimization.coverage>.2,'Overlaps must not shrink the entire building until they disappear below one pixel');
  assert.ok(validateAtlasLayout(house,{gutter:house.gutter}).coverage>.2);
  const broken=structuredClone(house);broken.uvIndices[1]=broken.uvIndices[0];
  assert.throws(()=>validateAtlasLayout(broken),e=>e.code==='UV_OVERLAP'&&e.triangles.some(([a,b])=>a===0&&b===1),'Validation identifies conflicting source triangles for chart repair');
});
