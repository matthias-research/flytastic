import test from 'node:test';
import assert from 'node:assert/strict';
import {houseTile} from '../scripts/fixtures/house-tile.mjs';
import {facadeStyle} from '../public/building-appearance.js';

test('real-building preview reconstructs the complete house with cached and freshly sampled roof colors',async t=>{
  const uuid='a5dbf073-1854-4841-a122-849e744be33c';
  const parts=[houseTile({uuid,objectType:'Sakrales Gebaeude'}),houseTile({uuid,color:[.8,.8,.2,1]})];
  const buffer=new ArrayBuffer(16+parts.reduce((n,p)=>n+p.byteLength,0)),view=new DataView(buffer);
  new Uint8Array(buffer).set(new TextEncoder().encode('cmpt'));view.setUint32(4,1,true);view.setUint32(8,buffer.byteLength,true);view.setUint32(12,parts.length,true);
  let offset=16;for(const part of parts){new Uint8Array(buffer,offset,part.byteLength).set(new Uint8Array(part));offset+=part.byteLength;}
  const originals=Object.fromEntries(['self','caches','createImageBitmap','OffscreenCanvas'].map(key=>[key,globalThis[key]]));
  t.after(()=>{for(const [key,value] of Object.entries(originals))if(value===undefined)delete globalThis[key];else globalThis[key]=value;});
  let cached=true,result,photoRequests=0;
  globalThis.self={location:{origin:'http://localhost'},postMessage:data=>{result=data;}};
  globalThis.caches={open:async()=>({match:async()=>cached?{json:async()=>[[183,95,61],[130,116,104]]}:null,put:async()=>{},keys:async()=>[]})};
  globalThis.createImageBitmap=async()=>({close(){}});
  const pixels=new Uint8ClampedArray(256*256*4);for(let i=0;i<pixels.length;i+=4)pixels.set([177,85,49,255],i);
  globalThis.OffscreenCanvas=class {getContext(){return {drawImage(){},getImageData:()=>({data:pixels})};}};
  t.mock.method(globalThis,'fetch',async()=>{photoRequests++;return new Response(new Uint8Array(1));});
  await import('../public/near-detail-worker.js');
  const tile={url:'https://3d.geo.admin.ch/ch.swisstopo.swissbuildings3d.3d/v1/20260520/fixture.b3dm',frame:[1,0,0,0,0,1,0,0,0,0,1,0,0,0,0,1],upAxis:'Z'};
  for(const hit of [true,false]){
    cached=hit;result=undefined;
    await self.onmessage({data:{type:'extract',id:1,tile,part:1,feature:0,buffer,modelOptions:{preview:true}}});
    assert.equal(result.error,undefined,result.error);assert.equal(result.house.mesh.length,2);assert.equal(result.house.uvs,undefined);
    assert.deepEqual(result.source.members,[{part:0,feature:0},{part:1,feature:0}]);assert.deepEqual(result.style,facadeStyle(uuid,1));
    assert.deepEqual(result.house.mesh[0].roofColor,hit?[183,95,61]:[177,85,49]);assert.equal(result.house.mesh[1].roofColor,null);
    assert.equal(result.house.mesh[1].churchType,'church','Wall inherits the church classification from the matching roof');
  }
  assert.ok(photoRequests>0,'Uncached previews sample aerial imagery with a valid abort signal');
});
