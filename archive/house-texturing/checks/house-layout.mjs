import test from 'node:test';
import assert from 'node:assert/strict';
import {prepareHouse,faceToAtlas,resizeHouse,houseGltf,bindAtlasTriangles} from '../public/house-geometry.js';
import {compactHouse,expandHouse} from '../public/house-layout.js';
import {validateAtlasLayout} from '../public/house-atlas-layout.js';

test('compact UV layouts reload source geometry without persisting vertices or per-triangle UV copies',()=>{
  const triangles=[[[6378137,0,0],[6378137,8,0],[6378143,8,0]],[[6378137,0,0],[6378143,8,0],[6378143,0,0]]].map(points=>({points,color:[.6,.6,.6]}));
  const house=prepareHouse(triangles),layout=compactHouse(house),expanded=expandHouse(layout,[...triangles].reverse());
  assert.equal(layout.size,4096);assert.equal(layout.mesh,undefined);assert.equal(layout.faces[0].points,undefined);assert.equal(layout.faces[0].boundary,undefined);
  assert.deepEqual(expanded.mesh,house.mesh);assert.equal(expanded.faces[0].boundary.length,4);assert.equal(compactHouse(expanded),layout);
  house.faces[0].points.forEach((t,i)=>t.forEach((p,j)=>p.forEach((v,k)=>assert.ok(Math.abs(v-expanded.faces[0].points[i][j][k])<1e-8))));
  assert.throws(()=>expandHouse(layout,triangles.slice(1)),/no longer matches/);
});
test('upgrading a 1K layout to 4K keeps every normalized UV and photo frame',()=>{
  const triangles=[{points:[[0,0,0],[3,0,0],[0,4,0]],color:[.6,.6,.6]}],old=prepareHouse(triangles,1024),next=resizeHouse(old);
  assert.equal(next.size,4096);assert.deepEqual(next.faces[0].points,old.faces[0].points);
  for(const p of old.faces[0].points[0])assert.deepEqual(faceToAtlas(next.faces[0],p).map(v=>v/4096),faceToAtlas(old.faces[0],p).map(v=>v/1024));
  const uv=h=>{const gltf=houseGltf(h,'test.jpg'),bytes=Buffer.from(gltf.buffers[0].uri.split(',')[1],'base64'),view=gltf.bufferViews[1];return bytes.subarray(view.byteOffset,view.byteOffset+view.byteLength);};
  assert.deepEqual(uv(next),uv(old));assert.equal(old.size,1024);
});

test('subpixel packing tolerances remain unchanged when scaling a layout to 4K',()=>{
  const house=prepareHouse([{points:[[0,0,0],[.1,0,0],[0,.1,0]],color:[.6,.6,.6]}],1024);
  house.faces[0].atlasTransform=[100,0,100,0,110,100];
  assert.equal(validateAtlasLayout(resizeHouse(house)).coverage,validateAtlasLayout(house).coverage);
});

test('UV cuts inside a selectable face survive compact storage, scaling and model export',()=>{
  const triangles=[[[6378137,0,0],[6378137,2,0],[6378137,2,2]],[[6378137,0,0],[6378137,2,2],[6378137,0,2]]].map(points=>({points,color:[.6,.6,.6]}));
  const house=prepareHouse(triangles,1024,{pack:false});
  house.uvs=[[10,10],[80,10],[80,80],[130,10],[200,80],[130,80]];house.uvIndices=[[0,1,2],[3,4,5]];house.uvCharts=[0,1];
  house.faces[0].rect={x:10,y:10,w:190,h:70};bindAtlasTriangles(house);
  assert.equal(house.faces.length,1);assert.ok(validateAtlasLayout(house,{gutter:3}).coverage>0);
  const next=resizeHouse(house),layout=compactHouse(next),expanded=expandHouse(layout,triangles),model=houseGltf(expanded,'test.jpg');
  const bytes=Buffer.from(model.buffers[0].uri.split(',')[1],'base64'),view=model.bufferViews[1],uv=Array.from({length:12},(_,i)=>bytes.readFloatLE(view.byteOffset+i*4));
  const expected=house.uvIndices.flatMap(t=>t.flatMap(i=>house.uvs[i].map(v=>v/1024)));
  uv.forEach((v,i)=>assert.ok(Math.abs(v-expected[i])<1e-7));
  assert.notDeepEqual(uv.slice(0,2),uv.slice(6,8),'One world vertex has separate coordinates on the two sides of a cut');
  assert.equal(expanded.faces.length,1);assert.deepEqual(expanded.uvCharts,[0,1]);
});
