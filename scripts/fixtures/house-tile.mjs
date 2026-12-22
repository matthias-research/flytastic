export function houseTile({uuid,objectType,color=[.8,.2,.2,1],points=[0,0,0, 12,0,0, 0,12,0]}={}) {
  const binary=new ArrayBuffer(56),view=new DataView(binary);
  points.forEach((x,i)=>view.setFloat32(i*4,x,true));
  [0,1,2].forEach((x,i)=>view.setUint16(48+i*2,x,true));
  const gltf={asset:{version:'2.0'},buffers:[{byteLength:56}],bufferViews:[{buffer:0,byteOffset:0,byteLength:36},{buffer:0,byteOffset:36,byteLength:12},{buffer:0,byteOffset:48,byteLength:6}],
    accessors:[{bufferView:0,type:'VEC3',componentType:5126,count:3},{bufferView:1,type:'SCALAR',componentType:5126,count:3},{bufferView:2,type:'SCALAR',componentType:5123,count:3}],
    materials:[{pbrMetallicRoughness:{baseColorFactor:color}}],meshes:[{primitives:[{attributes:{POSITION:0,_BATCHID:1},indices:2,material:0}]}],
    nodes:[{mesh:0}],scenes:[{nodes:[0]}],scene:0};
  const encoded=new TextEncoder().encode(JSON.stringify(gltf)),jl=Math.ceil(encoded.length/4)*4,glb=new ArrayBuffer(28+jl+56),g=new DataView(glb);
  g.setUint32(0,0x46546c67,true);g.setUint32(4,2,true);g.setUint32(8,glb.byteLength,true);g.setUint32(12,jl,true);g.setUint32(16,0x4e4f534a,true);
  new Uint8Array(glb,20,jl).fill(32);new Uint8Array(glb,20,encoded.length).set(encoded);g.setUint32(20+jl,56,true);g.setUint32(24+jl,0x004e4942,true);new Uint8Array(glb,28+jl).set(new Uint8Array(binary));
  const ft=new TextEncoder().encode(JSON.stringify({BATCH_LENGTH:1,RTC_CENTER:[6378137,0,0]})),fl=Math.ceil(ft.length/8)*8;
  const bt=new TextEncoder().encode(JSON.stringify({UUID:uuid?[uuid]:undefined,OBJEKTART:objectType?[objectType]:undefined})),bl=Math.ceil(bt.length/8)*8;
  const result=new ArrayBuffer(28+fl+bl+glb.byteLength),r=new DataView(result);new Uint8Array(result).set(new TextEncoder().encode('b3dm'));r.setUint32(4,1,true);r.setUint32(8,result.byteLength,true);r.setUint32(12,fl,true);r.setUint32(20,bl,true);
  new Uint8Array(result,28,fl).fill(32);new Uint8Array(result,28,ft.length).set(ft);new Uint8Array(result,28+fl,bl).fill(32);new Uint8Array(result,28+fl,bt.length).set(bt);new Uint8Array(result,28+fl+bl).set(new Uint8Array(glb));return result;
}
