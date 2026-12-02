import {mkdir,readFile,writeFile,cp,readdir,rm} from 'node:fs/promises';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {readCatalog,DEFAULT_DATA} from '../lib/data.mjs';

const root=fileURLToPath(new URL('../',import.meta.url));
const output=path.join(root,'.cloudflare');
// The build owns only this ignored directory, never source or local textures.
await mkdir(output,{recursive:true});
await rm(path.join(output,'public'),{recursive:true,force:true});
await cp(path.join(root,'public'),path.join(output,'public'),{recursive:true});
const vendor=path.join(output,'public/vendor');
await mkdir(path.join(vendor,'draco'),{recursive:true});
await mkdir(path.join(vendor,'geotiff'),{recursive:true});
await mkdir(path.join(vendor,'xatlas'),{recursive:true});
await cp(path.join(root,'node_modules/cesium/Build/Cesium'),path.join(vendor,'cesium'),{recursive:true});
await writeFile(path.join(vendor,'draco/decoder.js'),(await readFile(path.join(root,'node_modules/draco3d/draco_decoder_nodejs.js'),'utf8'))+'\nexport default DracoDecoderModule;');
await cp(path.join(root,'node_modules/draco3d/draco_decoder.wasm'),path.join(vendor,'draco/decoder.wasm'));
await cp(path.join(root,'node_modules/geotiff/dist-browser/geotiff.js'),path.join(vendor,'geotiff/geotiff.js'));
const xatlas=await readFile(path.join(root,'node_modules/xatlas-wasm/dist/index.mjs'),'utf8');
const expression='new URL("xatlas.wasm", import.meta.url).href';
if(!xatlas.includes(expression))throw Error('xatlas loader changed; review its browser URL handling.');
await writeFile(path.join(vendor,'xatlas/index.js'),xatlas.replace(expression,'new URL("/vendor/xatlas/xatlas.wasm", globalThis.location.href).href'));
await cp(path.join(root,'node_modules/xatlas-wasm/dist/xatlas.wasm'),path.join(vendor,'xatlas/xatlas.wasm'));
for(const file of ['LICENSE','NOTICE'])await cp(path.join(root,'node_modules/xatlas-wasm',file),path.join(vendor,'xatlas',file+'.txt'));
let catalog=[];
try {
  catalog=(await readCatalog(process.env.FLYTASTIC_DATA||DEFAULT_DATA)).map(({index,...pack})=>({...pack,chunkSize:32*1024*1024,ranges:Array.from({length:(index.length-16)/8},(_,i)=>[index.readInt32LE(16+i*8),index.readInt32LE(20+i*8)])}));
}catch(error){if(error.code!=='ENOENT')throw error;console.log('Original dataset unavailable; building Swisstopo only.');}
await writeFile(path.join(output,'catalog.json'),JSON.stringify(catalog));
await writeFile(path.join(output,'public/_headers'),`/*
  X-Content-Type-Options: nosniff
  Referrer-Policy: strict-origin-when-cross-origin
  Permissions-Policy: geolocation=(self), camera=(self)

/vendor/*
  Cache-Control: public, max-age=3600
`);
console.log('Cloudflare assets and '+catalog.length+' original imagery catalogs prepared in .cloudflare/.');
