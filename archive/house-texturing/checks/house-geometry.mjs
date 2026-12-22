import test from 'node:test';
import assert from 'node:assert/strict';
import {prepareHouse,frameCorners,homography,project,pickFace,houseGltf,faceToAtlas,atlasToFace,uprightHouse,remapFaceEdits,faceBoundaryEdges} from '../public/house-geometry.js';

test('perspective correction maps every anchor and rejects folds and degeneracy',()=>{
  const from=[[0,0],[10,0],[10,8],[0,8]],to=[[120,20],[740,110],[610,630],[80,550]],h=homography(from,to);
  from.forEach((p,i)=>project(h,p).forEach((v,j)=>assert.ok(Math.abs(v-to[i][j])<1e-8)));
  assert.throws(()=>homography(from,[[0,0],[10,10],[10,0],[0,10]]));
  assert.throws(()=>homography(from,[[0,0],[1,0],[2,0],[3,0]]));
});

test('non-convex coplanar connected triangles share one face, holes remain empty, UVs are separate across seams',()=>{
  const p=[[0,0,0],[3,0,0],[3,1,0],[1,1,0],[1,3,0],[0,3,0]];
  const triangles=[[0,1,3],[1,2,3],[0,3,5],[3,4,5]].map(ids=>({points:ids.map(i=>p[i]),color:[.6,.6,.6]}));
  triangles.push({points:[[0,0,0],[0,0,3],[3,0,0]],color:[.7,.7,.7]});
  const h=prepareHouse(triangles);assert.equal(h.faces.length,2);assert.equal(h.faces[0].boundary.length,6);
  assert.equal(pickFace(h,[.5,.5,10],[0,0,-1]),'f0');assert.equal(pickFace(h,[2,2,10],[0,0,-1]),undefined);
  for(const f of h.faces){assert.equal(frameCorners(f).length,4);assert.ok(f.rect.x+f.rect.w<=4096&&f.rect.y+f.rect.h<=4096);}
  assert.deepEqual(prepareHouse(triangles),h,'Layout deterministic');
  const gltf=houseGltf(h,'/test.jpeg');assert.equal(gltf.accessors[0].count,15);assert.equal(gltf.accessors[1].count,15);
});

test('a planar face with an interior hole keeps both boundary loops and cannot be picked in the hole',()=>{
  const p=[[0,0,0],[4,0,0],[4,4,0],[0,4,0],[1,1,0],[3,1,0],[3,3,0],[1,3,0]],tris=[];
  for(let i=0;i<4;i++){const j=(i+1)%4;for(const ids of [[i,j,j+4],[i,j+4,i+4]])tris.push({points:ids.map(k=>p[k]),color:[.6,.6,.6]});}
  const house=prepareHouse(tris);assert.equal(house.faces.length,1);assert.equal(house.faces[0].boundary.length,8);
  assert.equal(pickFace(house,[2,2,10],[0,0,-1]),undefined);assert.equal(pickFace(house,[.5,2,10],[0,0,-1]),'f0');
});

test('legacy outlines recover boundary loops from duplicated triangles without changing frozen layouts',()=>{
  const p=[[0,0,0],[4,0,0],[4,4,0],[0,4,0],[1,1,0],[3,1,0],[3,3,0],[1,3,0]],triangles=[];
  for(let i=0;i<4;i++){const j=(i+1)%4;for(const ids of [[i,j,j+4],[i,j+4,i+4]])triangles.push({points:ids.map(k=>p[k]),color:[.6,.6,.6]});}
  const clean=prepareHouse(triangles),legacy=prepareHouse([...triangles,...triangles]),before=structuredClone(legacy);
  assert.equal(legacy.faces[0].boundary.length,0,'Duplicate source triangles hid all edges in the old layout');
  const edges=faceBoundaryEdges(legacy,legacy.faces[0]);assert.equal(edges.length,8,'Outer and inner boundary loops are recovered');
  const edgeKeys=values=>values.map(e=>e.world.map(p=>p.join(',')).sort().join('|')).sort();
  assert.deepEqual(edgeKeys(edges),edgeKeys(clean.faces[0].boundary));
  assert.deepEqual(legacy,before,'Display outlines leave saved geometry, UVs, and revisions untouched');
  assert.equal(faceBoundaryEdges(legacy,legacy.faces[0]),edges,'Recovered outlines are cached');
  assert.equal(faceBoundaryEdges(clean,clean.faces[0]),clean.faces[0].boundary,'Existing boundaries are reused');
});

test('wall coordinates follow geographic up even when the first triangle edge is diagonal',()=>{
  // At the equator geographic up is ECEF +X. The facade extends along +Y.
  const a=[6378137,0,0],b=[6378137,8,0],c=[6378143,8,0],d=[6378143,0,0];
  const house=prepareHouse([[a,c,d],[a,b,c]].map(points=>({points,color:[.6,.6,.6]}))),f=house.faces[0];
  assert.equal(house.version,2);assert.ok(Math.abs(f.width-8)<1e-5);assert.ok(Math.abs(f.height-6)<1e-5);
  f.points[0].forEach((p,i)=>p.forEach((v,j)=>assert.ok(Math.abs(v-[[0,6],[8,0],[0,0]][i][j])<1e-5,'Wall top is the top of the photograph frame')));
  const alternate=prepareHouse([[b,c,d],[b,d,a]].map(points=>({points,color:[.6,.6,.6]}))).faces[0];
  assert.ok(Math.abs(alternate.width-f.width)<1e-10);assert.ok(Math.abs(alternate.height-f.height)<1e-10);
  for(const rotation of [0,90])for(const p of [[0,0],[8,6],[3.2,4.7]]) {
    const face={...f,rect:{x:10,y:20,w:200,h:300,rotation}},roundtrip=atlasToFace(face,faceToAtlas(face,p));
    roundtrip.forEach((v,i)=>assert.ok(Math.abs(v-p[i])<1e-10));
  }
});

test('explicit legacy UV upgrade preserves photo correspondence and exact geometry',()=>{
  const a=[6378137,0,0],b=[6378137,8,0],c=[6378143,8,0],d=[6378143,0,0];
  const current=prepareHouse([[a,c,d],[a,b,c]].map(points=>({points,color:[.6,.6,.6]}))),old=structuredClone(current),f=old.faces[0],root=Math.sqrt(2);
  const rotate=([x,y])=>[(x+y)/root,(-x+y+8)/root];
  f.points=f.points.map(t=>t.map(rotate));f.boundary.forEach(e=>e.points=e.points.map(rotate));f.width=f.height=14/root;delete f.rect.rotation;old.version=1;
  const imagePoint=p=>[100+p[0]*30,150+p[1]*30];
  const edits={f0:{image:'/original.png',handles:frameCorners(f).map(([x,y])=>imagePoint([(x*root-y*root+8)/2,(x*root+y*root-8)/2])),author:'Owner'}};
  const upgraded=uprightHouse(old),mapped=remapFaceEdits(old,upgraded,edits),h=homography(frameCorners(upgraded.faces[0]),mapped.f0.handles);
  assert.equal(mapped.f0.image,edits.f0.image);assert.equal(mapped.f0.author,'Owner');assert.deepEqual(upgraded.mesh,old.mesh);assert.deepEqual(upgraded.origin,old.origin);
  frameCorners(upgraded.faces[0]).forEach(p=>project(h,p).forEach((v,i)=>assert.ok(Math.abs(v-imagePoint(p)[i])<1e-8)));
});


test('live preview face attributes isolate each face without changing geometry or UVs',()=>{
  const house=prepareHouse([
    {points:[[0,0,0],[3,0,0],[0,3,0]],color:[.6,.6,.6]},
    {points:[[0,0,0],[0,0,3],[3,0,0]],color:[.7,.7,.7]},
  ]);
  const saved=houseGltf(house,'/atlas.jpeg'),preview=houseGltf(house,'/atlas.jpeg',{previewFaceIds:true});
  assert.equal(saved.meshes[0].primitives[0].attributes._PREVIEW_FACE,undefined);
  const accessor=preview.accessors[preview.meshes[0].primitives[0].attributes._PREVIEW_FACE],view=preview.bufferViews[accessor.bufferView];
  const bytes=Buffer.from(preview.buffers[0].uri.split(',')[1],'base64');
  const ids=Array.from({length:accessor.count},(_,i)=>bytes.readFloatLE(view.byteOffset+i*4));
  assert.deepEqual(ids,house.faces.flatMap((f,i)=>f.members.flatMap(()=>[i,i,i])));
  const originalBytes=Buffer.from(saved.buffers[0].uri.split(',')[1],'base64');
  assert.deepEqual(bytes.subarray(0,originalBytes.length),originalBytes,'Saved positions, UVs and normals are byte-for-byte unchanged');
});
