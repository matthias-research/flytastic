import {mkdir,readFile,writeFile} from 'node:fs/promises';
import {createHash} from 'node:crypto';
import draco from 'draco3d';
import {buildingSamples} from '../../../public/near-detail-models.js';
import {identity} from '../../../public/near-detail-policy.js';
import {prepareHouse,faceSignature} from '../public/house-geometry.js';
import {validateAtlasLayout} from '../public/house-atlas-layout.js';
import {optimizeHouse} from '../lib/house-optimize.mjs';

const url='https://3d.geo.admin.ch/ch.swisstopo.swissbuildings3d.3d/v1/20260520/11/1263/1462.b3dm';
const directory=new URL('../.local/house-atlas-benchmark/',import.meta.url);await mkdir(directory,{recursive:true});
let bytes;
for(const path of [new URL('source.b3dm',directory),new URL(`../.local/ritterhaus-inspect/${createHash('sha256').update(url).digest('hex')}`,import.meta.url)]){try{bytes=await readFile(path);break;}catch(e){if(e.code!=='ENOENT')throw e;}}
if(!bytes){const response=await fetch(url);if(!response.ok)throw Error(`Source HTTP ${response.status}`);bytes=Buffer.from(await response.arrayBuffer());await writeFile(new URL('source.b3dm',directory),bytes);}
const decoder=await draco.createDecoderModule(),triangles=await buildingSamples(bytes.buffer.slice(bytes.byteOffset,bytes.byteOffset+bytes.byteLength),identity(),()=>decoder,'Y',{part:0,feature:1});
const before=prepareHouse(triangles),after=await optimizeHouse(triangles,{progress:console.log});
const metrics=house=>{const packed=validateAtlasLayout(house);return {triangles:house.mesh.length,coverage:packed.coverage,faces:house.faces.length};};
const walls=after.faces.filter(f=>f.priority==='wall'&&f.area>100).map(f=>{
  const old=before.faces.find(p=>faceSignature(before,p)===faceSignature(after,f));
  const area=t=>Math.abs((t[1][0]-t[0][0])*(t[2][1]-t[0][1])-(t[1][1]-t[0][1])*(t[2][0]-t[0][0]))/2;
  const density=Math.sqrt(f.atlasTriangles.reduce((sum,t)=>sum+area(t),0)/f.points.reduce((sum,t)=>sum+area(t),0)),oldDensity=Math.sqrt(old.rect.w*old.rect.h/(old.width*old.height));
  return {face:f.id,before:[Math.round(old.width*oldDensity),Math.round(old.height*oldDensity)],after:[Math.round(f.width*density),Math.round(f.height*density)],pixelAreaGain:+(density**2/oldDensity**2).toFixed(2)};
});
const report={building:'Ritterhaus Uerikon',source:url,before:metrics(before),after:{...metrics(after),...after.optimization},walls};
await Promise.all([writeFile(new URL('before.json',directory),JSON.stringify(before)),writeFile(new URL('after.json',directory),JSON.stringify(after)),writeFile(new URL('report.json',directory),JSON.stringify(report,null,2))]);
console.log(JSON.stringify(report,null,2));
