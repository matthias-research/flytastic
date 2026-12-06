import test from 'node:test';
import assert from 'node:assert/strict';
import {surfaceKind,prepareHouse,houseGltf,faceColorKey,faceBaseColor} from '../public/house-geometry.js';
import {houseGlb} from '../public/house-export.js';

test('untextured houses have no UVs, images or texture coordinates',()=>{
  const house=prepareHouse([{points:[[0,0,0],[1,0,0],[0,0,1]],color:[.6,.6,.6]}],undefined,{pack:false});
  assert.equal(house.uvs,undefined);assert.equal(house.faces[0].rect,undefined);
  const gltf=houseGltf(house,undefined,{colors:{[faceColorKey(house,house.faces[0])]:'#ff0000'}});
  assert.equal(gltf.images,undefined);assert.equal(gltf.textures,undefined);
  const attrs=gltf.meshes[0].primitives[0].attributes;
  assert.equal(attrs.TEXCOORD_0,undefined);assert.ok(Number.isInteger(attrs.COLOR_0));
  assert.ok(houseGlb(house,undefined,undefined).byteLength>0);
});
test('wall and roof classification follows surface slope in local coordinates',()=>{
  const house={origin:[0,0,0],mesh:[{points:[[0,0,0],[1,0,0],[0,0,1]]},{points:[[0,0,0],[1,0,0],[0,1,.5]]}]};
  assert.equal(surfaceKind(house,{members:[0]}),'wall');assert.equal(surfaceKind(house,{members:[1]}),'roof');
});

test('face colors follow geometry across face order and UV generation',()=>{
  const triangles=[{points:[[0,0,0],[1,0,0],[0,0,1]],color:[.6,.6,.6]},{points:[[0,2,0],[1,2,0],[0,2,1]],color:[.6,.6,.6]}];
  const plain=prepareHouse(triangles,undefined,{pack:false}),mapped=prepareHouse([...triangles].reverse());
  const key=faceColorKey(plain,plain.faces[0]),colors={[key]:'#ff0000'};
  assert.notEqual(plain.faces[0].id,mapped.faces[1].id);
  assert.equal(faceColorKey(mapped,mapped.faces[1]),key);assert.equal(faceBaseColor(mapped,mapped.faces[1],colors),'#ff0000');
  assert.notEqual(faceBaseColor(mapped,mapped.faces[0],colors),'#ff0000');
});
