import {houseGeometry,cross} from './house-geometry.js';
const aligned=n=>(n+3)&~3;

const normalized=v=>{const length=Math.hypot(...v);return v.map(n=>n/length);};

// The editor mesh contains ECEF offsets. Export a nearby, metre-scale,
// right-handed frame with east +X, up +Y and south +Z for ordinary 3D tools.
export function exportFrame(origin) {
  const up=Math.hypot(...origin)>1e6?normalized([origin[0],origin[1],origin[2]/(1-0.0066943799901413165)]):[0,0,1];
  const east=Math.hypot(up[0],up[1])>1e-10?normalized([-up[1],up[0],0]):[1,0,0];
  const south=cross(east,up);
  return [0,1,2].flatMap(i=>[east[i],up[i],south[i],0]).concat([0,0,0,1]);
}

export function houseGlb(house,textureBytes,mimeType,{name='House',source,colors}={}) {
  if(textureBytes&&!['image/jpeg','image/png'].includes(mimeType))throw Error('GLB textures must be JPEG or PNG.');
  if(textureBytes&&!textureBytes.byteLength)throw Error('The export texture is empty.');
  const textured=Boolean(textureBytes);
  textureBytes||=new Uint8Array();
  const {gltf,geometry}=houseGeometry(house,textured?'embedded.png':undefined,{colors});
  const textureOffset=aligned(geometry.length);
  gltf.asset.generator='Flytastic';
  gltf.nodes[0]={mesh:0,name,matrix:exportFrame(house.origin)};
  gltf.extras={ecefOrigin:house.origin,units:'metres',...(source?{source}:{})};
  if(textured){gltf.images=[{bufferView:gltf.bufferViews.length,mimeType}];
  gltf.bufferViews.push({buffer:0,byteOffset:textureOffset,byteLength:textureBytes.length});}
  return packGlb({gltf,geometry},textureBytes);
}

export function packGlb({gltf,geometry},textureBytes=new Uint8Array()){
  const textureOffset=aligned(geometry.length),binLength=textureOffset+textureBytes.length;
  gltf.buffers=[{byteLength:binLength}];
  const json=new TextEncoder().encode(JSON.stringify(gltf)),jsonLength=aligned(json.length),binaryLength=aligned(binLength);
  const bytes=new Uint8Array(12+8+jsonLength+8+binaryLength),header=new DataView(bytes.buffer);
  header.setUint32(0,0x46546c67,true);header.setUint32(4,2,true);header.setUint32(8,bytes.length,true);
  header.setUint32(12,jsonLength,true);header.setUint32(16,0x4e4f534a,true);bytes.fill(32,20,20+jsonLength);bytes.set(json,20);
  const start=20+jsonLength;header.setUint32(start,binaryLength,true);header.setUint32(start+4,0x004e4942,true);
  bytes.set(geometry,start+8);bytes.set(textureBytes,start+8+textureOffset);
  return bytes;
}
