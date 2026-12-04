import test from 'node:test';
import assert from 'node:assert/strict';
import {prepareHouse,faceToAtlas} from '../public/house-geometry.js';
import {houseGlb,exportFrame} from '../public/house-export.js';
import {optimizeHouse} from '../lib/house-optimize.mjs';
import {curvedHouse} from '../scripts/fixtures/curved-house.mjs';

function parse(bytes) {
  const header=new DataView(bytes.buffer,bytes.byteOffset,bytes.byteLength);
  assert.equal(header.getUint32(0,true),0x46546c67);assert.equal(header.getUint32(4,true),2);assert.equal(header.getUint32(8,true),bytes.length);
  const length=header.getUint32(12,true);assert.equal(length%4,0);assert.equal(header.getUint32(16,true),0x4e4f534a);
  const gltf=JSON.parse(new TextDecoder().decode(bytes.subarray(20,20+length))),start=20+length;
  assert.equal(header.getUint32(start+4,true),0x004e4942);assert.equal(start+8+header.getUint32(start,true),bytes.length);
  return {gltf,bin:bytes.subarray(start+8)};
}
const close=(a,b)=>assert.ok(Math.abs(a-b)<1e-6,`${a} ≈ ${b}`);

for(const indexed of [false,true])test(`GLB embeds the complete house, normals, UVs and texture (${indexed?'indexed charts':'legacy planar layout'})`,async()=>{
  const house=indexed?await optimizeHouse(curvedHouse(),{budgetMs:0}):prepareHouse([{points:[[0,0,0],[5,0,0],[0,0,7]],color:[.6,.6,.6]}]);
  const texture=new Uint8Array([255,216,255,217,1]);
  const {gltf,bin}=parse(houseGlb(house,texture,'image/jpeg',{name:'Test house',source:{buildingId:'test'}}));
  assert.equal(gltf.buffers[0].uri,undefined);assert.equal(gltf.images[0].uri,undefined);assert.equal(gltf.images[0].mimeType,'image/jpeg');
  assert.equal(gltf.nodes[0].name,'Test house');assert.deepEqual(gltf.extras.ecefOrigin,house.origin);
  assert.equal(gltf.accessors[0].count,house.mesh.length*3,'Exports every triangle, independent of face selection');
  assert.equal(gltf.accessors[1].count,gltf.accessors[0].count);assert.equal(gltf.accessors[2].count,gltf.accessors[0].count);
  const image=gltf.bufferViews[gltf.images[0].bufferView];assert.equal(image.byteOffset%4,0);assert.deepEqual(bin.subarray(image.byteOffset,image.byteOffset+image.byteLength),texture);
  const read=index=>{const a=gltf.accessors[index],view=gltf.bufferViews[a.bufferView];return new DataView(bin.buffer,bin.byteOffset+view.byteOffset,view.byteLength);};
  const positions=read(0),uv=read(1);let vertex=0;
  for(const face of house.faces)for(const [local,member]of face.members.entries())for(let j=0;j<3;j++,vertex++) {
    house.mesh[member].points[j].forEach((v,k)=>close(positions.getFloat32(vertex*12+k*4,true),Math.fround(v)));
    const p=face.atlasTriangles?.[local][j]||faceToAtlas(face,face.points[local][j]);
    p.forEach((v,k)=>close(uv.getFloat32(vertex*8+k*4,true),v/house.size));
  }
});

test('export frame uses metres, a nearby origin, geographic up and right-handed Y-up axes',()=>{
  const origin=[6378137,0,0],m=exportFrame(origin),transform=p=>[0,1,2].map(i=>p.reduce((s,v,j)=>s+m[j*4+i]*v,0));
  assert.deepEqual(transform([0,5,0]),[5,0,0],'ECEF +Y points east at the equator');
  assert.deepEqual(transform([7,0,0]),[0,7,0],'Geographic up becomes +Y');
  assert.deepEqual(transform([0,0,3]),[0,0,-3],'North becomes -Z');
  assert.deepEqual(m.slice(12),[0,0,0,1],'No large ECEF translation enters the scene');
  assert.deepEqual(exportFrame([0,0,0]),[1,0,0,0,0,0,-1,0,0,1,0,0,0,0,0,1]);
});
