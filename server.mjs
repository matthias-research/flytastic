import http from 'node:http';
import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import { DEFAULT_DATA, readCatalog, readTile } from './lib/data.mjs';
import { ORIGINAL_MODEL, SWISSTOPO_MODEL } from './public/models.js';
import { createHouseStore } from './lib/house-store.mjs';

const root=process.env.FLYTASTIC_DATA||DEFAULT_DATA,port=Number(process.env.PORT||3000);
let packs=[];
try{packs=await readCatalog(root);}catch(error){console.warn(`Original dataset unavailable: ${error.message}\nSwisstopo streaming remains available.`);}
const publicRoot=new URL('./public/',import.meta.url),cesiumRoot=fileURLToPath(new URL('./node_modules/cesium/Build/Cesium/',import.meta.url));
const files=new Map([['/','index.html']]);
files.set('/house-appearance.js','house-appearance.js');
for(const name of ['house-photos.js','house-photos.css','house-export.js','house-colors.js'])files.set(`/${name}`,name);
for(const name of ['ambient-occlusion.js','ao-depth.js','building-appearance.js'])files.set(`/${name}`,name);
files.set('/vendor-modules.js','vendor-modules.js');
for(const name of ['mobile-fullscreen.js','mobile-fullscreen.css'])files.set(`/${name}`,name);
for(const name of ['house-optimize.js','house-prepare-worker.js','house-projection.js','house-selection.js'])files.set(`/${name}`,name);
const houseStore=createHouseStore(process.env.FLYTASTIC_TEXTURES||fileURLToPath(new URL('./.local/house-textures/',import.meta.url)));
for(const name of ['house-editor.html','house-editor.css','house-editor.js','house-geometry.js','house-atlas.js','house-textures.js','house-views.js','house-source.js','house-atlas-layout.js','house-layout.js','house-building.js'])files.set(`/${name}`,name);
for(const name of ['app.js','models.js','terrain.js','geometry-worker.js','lod.js','math.js','camera-state.js','flight.js','flight-controls.js','frame-metrics.js','flight-terrain.js','swiss-coordinates.js','quantized-mesh.js','surface-heights.js','surface-stream.js','surface-tile.js','surface-worker.js','surface-provider.js','renderers/flytastic.js','renderers/cesium.js','style.css'])files.set(`/${name}`,name);
const mime={html:'text/html; charset=utf-8',js:'text/javascript; charset=utf-8',css:'text/css; charset=utf-8',json:'application/json',wasm:'application/wasm',png:'image/png',jpg:'image/jpeg',jpeg:'image/jpeg',svg:'image/svg+xml'};
files.set('/snow.js','snow.js');
files.set('/terrain-normals.js','terrain-normals.js');
for(const name of ['near-detail.js','near-detail-shaders.js','near-detail-policy.js','near-detail-models.js','near-detail-worker.js','tree-photo-colors.js'])files.set(`/${name}`,name);
files.set('/tile-detail-terrain.js','tile-detail-terrain.js');
files.set('/walk-surface.js','walk-surface.js');
for(const name of ['renderers/label-visibility.js','label-worker.js','label-terrain.js'])files.set('/'+name,name);
files.set('/view-detail.js','view-detail.js');
for(const name of ['tree-finish.js','tree-detail.js','tree-draw.js','tree-geometry.js','tree-mesh-worker.js'])files.set(`/${name}`,name);
files.set('/house-numbers.js','house-numbers.js');
files.set('/house-numbers/manifest.json','house-numbers/manifest.json');
files.set('/place-search.js','place-search.js');
files.set('/map-navigation.js','map-navigation.js');
for(const name of ['osm.js','renderers/osm.js','route-labels.js','overlays/interlaken.json'])files.set('/'+name,name);
mime.txt='text/plain; charset=utf-8';
for(const name of ['geographic-labels.js','overlay-layout.js','overlay-flags.js','overlays/villages.json','overlays/peaks.json','overlays/flags.json','overlays/flags-979a1e2220220fc2.png','overlays/credits.html','overlays/flag-credits.json','overlays/LICENSE.txt'])files.set(`/${name}`,name);
files.set('/overlays/village-flags.json','overlays/village-flags.json');
files.set('/overlays/village-flag-credits.json','overlays/village-flag-credits.json');
files.set('/overlays/village-flag-credits.html','overlays/village-flag-credits.html');
const server=http.createServer(async(req,res)=>{
  try {
    const url=new URL(req.url,'http://localhost');
    if(url.pathname==='/api/house-textures'||url.pathname.startsWith('/api/house-textures/')){await houseStore(req,res,url);return;}
    if(!['GET','HEAD'].includes(req.method)){res.writeHead(405).end();return;}
    const pathname=new URL(req.url,'http://localhost').pathname;
    let body,type;
    if(pathname==='/api/models'){
      body=JSON.stringify([{...ORIGINAL_MODEL,available:packs.length>0},{...SWISSTOPO_MODEL,available:true}]);type=mime.json;
    }else if(pathname==='/api/catalog'){
      body=JSON.stringify(packs.map(({index,...pack})=>pack));type=mime.json;
    }else if(pathname==='/api/elevation'||pathname==='/api/tree'){
      body=await readFile(path.join(root,pathname.endsWith('elevation')?'elev100.dat':'elevtree.dat'));type='application/octet-stream';
    }else if(/^\/api\/tile\/[C-I]\/\d+\/\d+$/.test(pathname)){
      const [,,,id,x,y]=pathname.split('/'),pack=packs.find(p=>p.id===id);body=pack&&await readTile(root,pack,+x,+y);type='image/jpeg';
    }else if(pathname==='/vendor/xatlas/index.js'){
      body=(await readFile(new URL('./node_modules/xatlas-wasm/dist/index.mjs',import.meta.url),'utf8')).replace('new URL("xatlas.wasm", import.meta.url).href','new URL("/vendor/xatlas/xatlas.wasm", globalThis.location.href).href');type=mime.js;
    }else if(pathname==='/vendor/xatlas/xatlas.wasm'){
      body=await readFile(new URL('./node_modules/xatlas-wasm/dist/xatlas.wasm',import.meta.url));type=mime.wasm;
    }else if(pathname==='/vendor/draco/decoder.js'){
      body=(await readFile(new URL('./node_modules/draco3d/draco_decoder_nodejs.js',import.meta.url),'utf8'))+'\nexport default DracoDecoderModule;';type=mime.js;
    }else if(pathname==='/vendor/draco/decoder.wasm'){
      body=await readFile(new URL('./node_modules/draco3d/draco_decoder.wasm',import.meta.url));type=mime.wasm;
    }else if(pathname==='/vendor/geotiff/geotiff.js'){
      body=await readFile(new URL('./node_modules/geotiff/dist-browser/geotiff.js',import.meta.url));type=mime.js;
    }else if(pathname.startsWith('/vendor/cesium/')){
      const relative=decodeURIComponent(pathname.slice('/vendor/cesium/'.length)),file=path.resolve(cesiumRoot,relative),inside=path.relative(cesiumRoot,file);
      if(inside.startsWith('..')||path.isAbsolute(inside)){res.writeHead(403).end('Forbidden');return;}
      body=await readFile(file);type=mime[path.extname(file).slice(1)]||'application/octet-stream';
    }else if(/^\/house-numbers\/\d{2}-\d{1,2}\.gz$/.test(pathname)){
      body=await readFile(new URL(pathname.slice(1),publicRoot));type='application/gzip';
    }else if(/^\/overlays\/village-flags-[a-f0-9]{16}\.png$/.test(pathname)){
      body=await readFile(new URL(pathname.slice(1),publicRoot));type=mime.png;
    }else if(files.has(pathname)){
      const name=files.get(pathname);body=await readFile(new URL(name,publicRoot));type=mime[path.extname(name).slice(1)];
      if(pathname==='/'&&!packs.length)body=body.toString().replace('<option value="original">','<option value="original" disabled>').replace('<option value="swisstopo">','<option value="swisstopo" selected>');
    }
    if(body==null){res.writeHead(404).end('Not found');return;}
    res.writeHead(200,{'Content-Type':type,'Content-Length':Buffer.byteLength(body),'Cache-Control':pathname.startsWith('/api/tile/')||pathname==='/api/elevation'||pathname==='/api/tree'?'private, max-age=3600':'no-cache','X-Content-Type-Options':'nosniff'});
    res.end(req.method==='HEAD'?undefined:body);
  }catch(error){
    if(error.code==='ENOENT'||error.code==='EISDIR'){res.writeHead(404).end('Not found');return;}
    console.error(error);res.writeHead(500,{'Content-Type':'text/plain'}).end('Could not load the landscape. Check the server terminal.');
  }
});
server.listen(port,'127.0.0.1',()=>console.log(`Flytastic: http://localhost:${server.address().port}\nOriginal data: ${root}`));
