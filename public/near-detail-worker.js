import {DETAIL,buildingTileset,supplementalBuildings,completeTileCoverage,regionDistance,regionInView,regionsOverlap,identity,multiply} from './near-detail-policy.js';
import {treeSamples,treeTransforms,buildingSamples,absoluteTreeModels,resolveBuildingSource,tileParts} from './near-detail-models.js';
import {facadeStyle} from './building-appearance.js';
import {PHOTO_URL,PHOTO_LEVEL,photoPixel,canopyColor,treePhotoColor} from './tree-photo-colors.js';
import {loadVendorModule} from './vendor-modules.js';
import {sourceMembers} from './house-source.js';

const SOURCES={
  houses:buildingTileset,
  trees:'https://3d.geo.admin.ch/ch.swisstopo.vegetation.3d/v1/20250728/tileset.json',
};
const manifests=new Map(),photos=new Map();let selection,preparation,dracoReady,extraHouses;
async function response(url,signal,maxBytes) {
  signal=signal?AbortSignal.any([signal,AbortSignal.timeout(30000)]):AbortSignal.timeout(30000);
  const r=await fetch(url,{signal});if(!r.ok)throw Error(`Detail HTTP ${r.status}`);
  if(Number(r.headers.get('content-length'))>maxBytes){await r.body?.cancel();throw Error('Detail asset exceeds budget');}
  const reader=r.body.getReader(),chunks=[];let length=0;
  try {while(true){const {done,value}=await reader.read();if(done)break;length+=value.length;if(length>maxBytes)throw Error('Detail asset exceeds budget');chunks.push(value);}}
  finally{await reader.cancel().catch(()=>{});reader.releaseLock();}
  const bytes=new Uint8Array(length);let at=0;for(const b of chunks){bytes.set(b,at);at+=b.length;}return bytes.buffer;
}
async function manifest(url,signal) {
  if(manifests.has(url)){const value=manifests.get(url);manifests.delete(url);manifests.set(url,value);return value;}
  self.postMessage({type:'progress',stage:'loading nearby hierarchy'});
  const value=JSON.parse(new TextDecoder().decode(await response(url,signal,24*1024*1024)));
  manifests.set(url,value);while(manifests.size>6)manifests.delete(manifests.keys().next().value);return value;
}
async function discover(longitude,latitude,planes,signal,regions,sources=SOURCES) {
  const found=[];
  for(const [kind,url] of Object.entries(sources)) {
    async function visit(tile,base,frame,axis,depth=0) {
      if(signal.aborted)throw signal.reason;
      if(depth>32)throw Error('Detail hierarchy too deep');
      const region=tile.boundingVolume?.region;if(!region)return;
      if(regions?.length?!regions.some(r=>regionsOverlap(r.bounds,region)):regionDistance(region,longitude,latitude)>DETAIL.radius)return;
      const m=tile.transform?multiply(frame,tile.transform):frame;
      const uri=tile.content?.uri||tile.content?.url;
      if(uri) {
        const target=new URL(uri,base).href;
        if(!target.startsWith('https://3d.geo.admin.ch/'))throw Error('Unexpected scenery source');
        if(new URL(target).pathname.endsWith('.json')) {
          const data=await manifest(target,signal);await visit(data.root,target,m,data.asset?.gltfUpAxis||axis,depth+1);
        } else if(!tile.children?.length) {
          const distance=regionDistance(tile.boundingVolume.region,longitude,latitude);
          if(regions?.length||regionInView(tile.boundingVolume.region,planes))found.push({kind,url:target,frame:m,upAxis:axis,boundingVolume:tile.boundingVolume,distance});
        }
      }
      for(const child of tile.children||[])await visit(child,base,m,axis,depth+1);
    }
    const data=await manifest(url,signal);await visit(data.root,url,identity(),data.asset?.gltfUpAxis||'Y');
    if(kind==='houses')await visit(extraHouses??=supplementalBuildings(),url,identity(),'Y');
  }
  if(regions?.length) {
    return completeTileCoverage(found,regions);
  }
  // Ground-only mode retains its small view-based selection.
  return {tiles:Object.keys(sources).flatMap(kind=>found.filter(t=>t.kind===kind).sort((a,b)=>a.distance-b.distance).slice(0,DETAIL.maxTiles/2))};
}
async function draco() {
  return dracoReady ||= (async()=>{
    const {default:create}=await loadVendorModule('/vendor/draco/decoder.js');
    return create({wasmBinary:await response('/vendor/draco/decoder.wasm',undefined,1024*1024)});
  })().catch(error=>{dracoReady=undefined;throw error;});
}
async function photo(x,y,signal) {
  const key=`${x}/${y}`;
  if(photos.has(key))return photos.get(key);
  const bitmap=await createImageBitmap(new Blob([await response(`${PHOTO_URL}/${PHOTO_LEVEL}/${key}.jpeg`,signal,512*1024)],{type:'image/jpeg'}));
  try {
    const canvas=new OffscreenCanvas(256,256),ctx=canvas.getContext('2d',{willReadFrequently:true});ctx.drawImage(bitmap,0,0);
    const data=ctx.getImageData(0,0,256,256).data;photos.set(key,data);while(photos.size>32)photos.delete(photos.keys().next().value);return data;
  } finally {bitmap.close();}
}
let appearances=new Map();
function facadeData(tile,cached){
  return {url:tile.url,tile,cached,parts:[],records:appearances,edited:new Set()};
}
async function colorsFor(tile,buffer,signal) {
  // Cache only compact RGB values; source revision, transforms and monthly photo
  // edition participate in identity. Geometry always retains HTTP cache rules.
  const cacheKey=new URL(`/near-colors/v1/${new Date().toISOString().slice(0,7)}/${encodeURIComponent(tile.url+JSON.stringify(tile.frame))}`,self.location.origin).href;
  let cache,hit;try{cache=await caches.open('flytastic-detail-colors');hit=await cache.match(cacheKey);}catch{}
  if(hit&&tile.kind==='trees')return {colors:await hit.json(),cached:true};
  const facades=tile.kind==='houses'?facadeData(tile,Boolean(hit)):undefined;
  const samples=tile.kind==='trees'?treeSamples(buffer,tile.frame):await buildingSamples(buffer,tile.frame,draco,tile.upAxis,undefined,undefined,facades);
  if(hit)return {colors:await hit.json(),cached:true,facades:facades.parts,customHouses:facades.edited.size};
  if(samples.reduce((n,part)=>n+part.length,0)>DETAIL.maxFeatures)throw Error('Detail feature count exceeds budget');
  const pixels=new Map();
  function points(feature) {
    return (feature||[]).flatMap(({point:[lon,lat],weight})=>{
      const [x,y]=photoPixel(lon,lat),r=tile.kind==='trees'?2/(Math.cos(lat*Math.PI/180)*40075016.68557849/(256*2**PHOTO_LEVEL)):.6;
      return [-1,0,1].flatMap(dy=>[-1,0,1].map(dx=>({x:Math.floor(x+dx*r),y:Math.floor(y+dy*r),weight})));
    });
  }
  const sets=samples.map(part=>part.map(points));
  for(const part of sets)for(const feature of part)for(const {x,y} of feature)pixels.set(`${Math.floor(x/256)}/${Math.floor(y/256)}`,null);
  if(pixels.size>48)throw Error('Photo sampling exceeds local budget');
  // At most two photo transfers; never run a second model job in parallel.
  const pending=[...pixels.keys()];await Promise.all(Array.from({length:Math.min(2,pending.length)},async()=>{while(pending.length){const key=pending.shift(),[x,y]=key.split('/').map(Number);pixels.set(key,await photo(x,y,signal));}}));
  const colors=sets.map((part,pi)=>part.flatMap((feature,id)=>{
    if(!feature.length)return tile.kind==='trees'?[85,100,55]:[130,116,104];
    const samples=feature.map(({x,y,weight})=>{const d=pixels.get(`${Math.floor(x/256)}/${Math.floor(y/256)}`),at=((y%256)*256+x%256)*4;return {rgb:[d[at],d[at+1],d[at+2]],weight};});
    if(tile.kind==='trees')return treePhotoColor(canopyColor(samples.map(s=>s.rgb)),`${tile.url}:${pi}:${id}`);
    // Robust roof average, weighted by roof area. Remove deep shadows and bright
    // outliers while allowing genuinely gray, red, brown and green roofs.
    samples.sort((a,b)=>a.rgb.reduce((s,x)=>s+x,0)-b.rgb.reduce((s,x)=>s+x,0));
    const trim=Math.floor(samples.length/5),middle=samples.slice(trim,samples.length-trim),total=middle.reduce((s,p)=>s+p.weight,0);
    return [0,1,2].map(c=>Math.round(middle.reduce((s,p)=>s+p.rgb[c]*p.weight,0)/total));
  }));
  if(signal.aborted)throw signal.reason;
  if(cache)try{await cache.put(cacheKey,new Response(JSON.stringify(colors)));const keys=await cache.keys();for(const key of keys.slice(0,Math.max(0,keys.length-128)))await cache.delete(key);}catch{}
  return {colors,cached:false,facades:facades?.parts,customHouses:facades?.edited.size};
}
let walkRequest;
async function walkGrid(east,north,cell,signal){
  const {walkRegion,walkVertex,createWalkGrid}=await import('./walk-surface.js');
  const region=walkRegion(east,north,cell);
  const {tiles,groups}=await discover((region.bounds[0]+region.bounds[2])/2,(region.bounds[1]+region.bounds[3])/2,null,signal,[region],{houses:SOURCES.houses});
  if(groups[0].error)throw Error(groups[0].error);
  const surface=createWalkGrid(east,north,cell);
  // Include tiles behind and below the camera too. Rendering can cull those
  // tiles while we still need their geometry to stand on or turn in place.
  async function processTiles(){
    while(tiles.length){
      signal.throwIfAborted();
      const tile=tiles.pop(),buffer=await response(tile.url,signal,16*1024*1024);
      signal.throwIfAborted();
      const vertices=new WeakMap();
      function project(p){
        if(!vertices.has(p))vertices.set(p,walkVertex(p));
        return vertices.get(p);
      }
      await buildingSamples(buffer,tile.frame,draco,tile.upAxis,undefined,
        (a,b,c)=>surface.triangle(project(a),project(b),project(c)));
    }
  }
  await Promise.all(Array.from({length:Math.min(tiles.length,4)},processTiles));
  return surface.grid;
}
self.onmessage=async({data})=>{
  if(data.type==='appearances'){appearances=data.records;return;}
  if(data.type==='appearance'){appearances.set(data.key,data.appearance);return;}
  if(data.type==='facades'){
    const {tile,id,refresh}=data;
    try{
      const buffer=await response(data.blob||tile.url,undefined,16*1024*1024);
      const facade=facadeData(tile,true);
      await buildingSamples(buffer,tile.frame,draco,tile.upAxis,undefined,undefined,facade);
      self.postMessage({type:'facades',id,refresh,facades:facade.parts,customHouses:facade.edited.size},facade.parts.map(f=>f.pixels.buffer));
    }catch(error){self.postMessage({type:'facades',id,refresh,error:error.message});}
    return;
  }
  if(data.type==='cancelWalk'){walkRequest?.abort();return;}
  if(data.type==='walk'){
    // A landing supersedes outstanding tile fetches. Keep the worker's
    // hierarchy and decoder warm for the replacement request.
    walkRequest?.abort();
    const controller=walkRequest=new AbortController();
    const signal=AbortSignal.any([controller.signal,AbortSignal.timeout(30000)]);
    try{
      const grid=await walkGrid(data.east,data.north,data.cell,signal);
      if(!controller.signal.aborted)self.postMessage({type:'walk',id:data.id,grid},[grid.heights.buffer]);
    }catch(error){
      if(!controller.signal.aborted)self.postMessage({type:'walk',id:data.id,error:error.message});
    }finally{
      controller.abort();
      if(walkRequest===controller)walkRequest=undefined;
    }
    return;
  }
  if(data.type==='extract') {
    try {
      if(!data.tile.url.startsWith('https://3d.geo.admin.ch/ch.swisstopo.swissbuildings3d.3d/'))throw Error('Unexpected building source');
      const buffer=data.buffer||await response(data.tile.url,undefined,16*1024*1024);
      if(data.modelOptions?.preview){
        const source=resolveBuildingSource(buffer,data),members=sourceMembers(source);
        const {colors}=await colorsFor({...data.tile,kind:'houses'},buffer,AbortSignal.timeout(45000));
        data.modelOptions.roofs=Object.fromEntries(members.map(m=>[m.part+':'+m.feature,colors[m.part].slice(m.feature*3,m.feature*3+3)]));
        const props=tileParts(buffer)[source.part].properties,f=source.feature;
        data.modelOptions.style=facadeStyle(props.UUID?.[f]||props['gml:id']?.[f],props.EGID?.[f]||`${data.tile.url}:${source.part}:${f}`);
      }
      const triangles=await buildingSamples(buffer,data.tile.frame,draco,data.tile.upAxis,{part:data.part,feature:data.feature,roofs:data.modelOptions?.roofs??data.roofs});
      if(data.modelOptions?.preview){
        const {prepareHouse}=await import('./house-model.js');
        self.postMessage({type:'extracted',id:data.id,house:prepareHouse(triangles),style:data.modelOptions.style,source:resolveBuildingSource(buffer,data)});
        return;
      }
      const source=resolveBuildingSource(buffer,data);
      self.postMessage({type:'extracted',id:data.id,triangles,source});
    }catch(error){self.postMessage({type:'extracted',id:data.id,error:error.message});}
    return;
  }
  if(data.type==='cancel'){preparation?.abort();return;}
  if(data.type==='select') {
    selection?.abort();const controller=selection=new AbortController();
    try{const result=await discover(data.longitude,data.latitude,data.planes,controller.signal,data.regions);if(!controller.signal.aborted)self.postMessage({type:'selection',id:data.id,...result});}
    catch(error){if(!controller.signal.aborted)self.postMessage({type:'selection',id:data.id,error:String(error.message||error)});}
  }
  if(data.type==='prepare') {
    preparation?.abort();const controller=preparation=new AbortController();
    try {
      self.postMessage({type:'progress',stage:`preparing ${data.tile.kind}`});
      let buffer=await response(data.tile.url,controller.signal,data.colorsOnly?16*1024*1024:DETAIL.maxBytes);
      const {colors,cached,facades,customHouses}=await colorsFor(data.tile,buffer,controller.signal);
      const transfer=facades?.map(f=>f.pixels.buffer)??[];
      if(data.colorsOnly){
        let trees;
        if(data.treeDetail){
          try{trees=treeTransforms(buffer,data.tile.frame);}catch{/* Keep the original tile. */}
        }
        if(!controller.signal.aborted)self.postMessage({type:'prepared',id:data.id,colors,cached,customHouses,trees,facades},trees?.filter(Boolean).map(a=>a.buffer)??transfer);
        return;
      }
      if(data.tile.kind==='trees')buffer=absoluteTreeModels(buffer,data.tile.url);
      if(!controller.signal.aborted)self.postMessage({type:'prepared',id:data.id,colors,cached,customHouses,buffer,facades},[buffer,...transfer]);
    } catch(error){if(!controller.signal.aborted)self.postMessage({type:'prepared',id:data.id,error:String(error.message||error)});}
  }
};
