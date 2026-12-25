import {createSceneryShader} from './near-detail.js';
import {createDetailShaderWarmup} from './near-detail-shaders.js';
import {applyFacades,refreshHouse,houseSelection} from './house-overrides.js';
import {resolveHouseMembers} from './house-source.js';
import {buildingTileset,supplementalBuildings} from './near-detail-policy.js';

const SOURCES={houses:buildingTileset,trees:'https://3d.geo.admin.ch/ch.swisstopo.vegetation.3d/v1/20250728/tileset.json'};
const partsOf=content=>content.innerContents?.length?content.innerContents.flatMap(partsOf):[content];

// Cesium 1.146 normally constructs every descendant of an external tileset
// synchronously (up to tens of thousands here). For these explicit Swiss
// hierarchies, let Cesium create one level at a time as it traverses the view.
// Only these two instances are adapted. The shader clips the exact radius.
export function streamHierarchy(C,tileset,inRadius,clock=()=>performance.now(),onExpand){
  const load=tileset.loadTileset,remaining=new WeakMap();
  let budget=1;
  function visibility(frameState,mask){
    if(!inRadius(this))return C.CullingVolume.MASK_OUTSIDE;
    const result=C.Cesium3DTile.prototype.visibility.call(this,frameState,mask);
    if(result!==C.CullingVolume.MASK_OUTSIDE&&budget>0&&remaining.has(this)){
      const start=clock(),{resource,asset,children}=remaining.get(this);
      remaining.delete(this);
      for(const root of children)tileset.loadTileset(resource,{asset,root},this);
      onExpand?.();
      budget-=clock()-start;
    }
    return result;
  }
  function adapt(tile){
    tile.visibility=visibility;
    for(const child of tile.children)adapt(child);
  }
  adapt(tileset.root);
  tileset.loadTileset=function(resource,json,parent){
    const {children,...root}=json.root;
    const tile=load.call(this,resource,{...json,root},parent);
    tile.visibility=visibility;
    if(children?.length)remaining.set(tile,{resource,asset:json.asset,children});
    return tile;
  };
  return ()=>{budget=1;};
}

export function createViewDetail(C,viewer,{houseBatch,enabled=true,materialDetail=true,loop}={}){
  const entries=new Map(),roots=[],appearance={lights:1,ambient:1,walls:'#e9e7e2'};
  const warmup=createDetailShaderWarmup(C,viewer);
  let disposed=false,visible=false,worker,busy,job=0,frameNumber=0,failures=0,completed=0,cached=0,error='',retryAt=0,radius=0;
  // A missing optional module must not prevent either source tileset loading.
  let treeDetail,requestTrees=new URLSearchParams(globalThis.location?.search).get('treeDetail')!=='0';
  if(requestTrees)import('./tree-detail.js').then(({createTreeDetail})=>{
    if(!disposed){treeDetail=createTreeDetail(C,viewer,warmup);loop?.wake();}
  }).catch(error=>{
    requestTrees=false;
    console.warn('Keeping source trees:',error.message);
  });
  function shaderFor(kind){
    const shader=createSceneryShader(C,kind,appearance,undefined,undefined,materialDetail,true);
    shader.setUniform('u_ready',1);shader.setUniform('u_age',1);shader.setUniform('u_layerOpacity',visible?1:0);shader.setUniform('u_cameraRadius',radius);return shader;
  }
  function shaders(){return roots.map(r=>r.shader);}
  const inRadius=tile=>!radius||C.Cartesian3.distance(viewer.camera.positionWC,tile.boundingSphere.center)-tile.boundingSphere.radius<=radius;
  function drop(tile){
    const entry=entries.get(tile);if(!entry)return;entry.dead=true;
    if(busy===entry){worker?.postMessage({type:'cancel'});busy=undefined;}
    for(const detach of entry.detachModels)detach();entries.delete(tile);
  }
  function startWorker(){
    if(worker||performance.now()<retryAt)return;
    try{
      worker=new Worker(new URL('./near-detail-worker.js',import.meta.url),{type:'module',credentials:'same-origin'});
      worker.onmessage=({data})=>{
        if(disposed)return;
        loop?.wake();
        if(data.type==='facades'){
          for(const entry of entries.values())if(entry.id===data.id)applyFacades(entry,data);
          return;
        }
        if(data.type!=='prepared'||!busy||data.id!==busy.id)return;
        const entry=busy;busy=undefined;if(entry.dead)return;
        if(data.error||data.colors.length!==entry.parts.length||entry.parts.some((p,i)=>p.featuresLength*3!==data.colors[i]?.length)){
          failures++;entry.loading=false;entry.retryAt=performance.now()+30000;
          console.warn('Scenery hidden until sampled colors are available:',data.error||'Feature/color mismatch');return;
        }
        if(data.trees?.some(Boolean)){entry.trees=data.trees;entry.treeColors=data.colors.map(rgb=>Uint8Array.from(rgb));}
        entry.colors=data.colors;applyFacades(entry,data);entry.part=0;entry.feature=0;completed++;if(data.cached)cached++;
      };
      worker.onerror=()=>{failures++;worker?.terminate();worker=undefined;if(busy)busy.loading=false;busy=undefined;retryAt=performance.now()+30000;loop?.wakeAt(retryAt);};
    }catch{retryAt=performance.now()+30000;loop?.wakeAt(retryAt);}
  }
  async function load(kind,url){
    const shader=shaderFor(kind),ibl=new C.ImageBasedLighting({imageBasedLightingFactor:new C.Cartesian2(0,0)});
    ibl.update=()=>{};const root={kind,shader,ibl};roots.push(root);
    try{
      const tileset=await C.Cesium3DTileset.fromUrl(url,{
        maximumScreenSpaceError:kind==='houses'?8:16,
        dynamicScreenSpaceError:kind==='trees',dynamicScreenSpaceErrorDensity:0.0002,dynamicScreenSpaceErrorFactor:24,
        cacheBytes:(kind==='houses'?192:96)*1024*1024,maximumCacheOverflowBytes:(kind==='houses'?48:24)*1024*1024,
        cullRequestsWhileMoving:false,foveatedTimeDelay:0,preloadWhenHidden:false,
        customShader:shader,imageBasedLighting:ibl,environmentMapOptions:{enabled:false},
        colorBlendMode:C.Cesium3DTileColorBlendMode.HIGHLIGHT,shadows:C.ShadowMode.DISABLED,show:enabled,
      });
      if(disposed){tileset.destroy();return;}
      root.beginFrame=streamHierarchy(C,tileset,inRadius,undefined,loop?.wake);
      if(kind==='houses')tileset.loadTileset(tileset.resource,{asset:tileset.asset,root:supplementalBuildings()},tileset.root);
      root.tileset=tileset;
      root.removeLoad=tileset.tileLoad.addEventListener(tile=>{
        const url=tile.content.url;if(!url)return;
        const parts=partsOf(tile.content),entry={parts,detachModels:[],gpuPending:new Set(),ready:false,visibleFrame:-1,
          tile:{kind,url,frame:C.Matrix4.toArray(tile.computedTransform),upAxis:tileset.asset.gltfUpAxis||'Y',boundingVolume:tile._header.boundingVolume}};
        entry.onGpuReady=()=>{entry.gpuReady=true;};entries.set(tile,entry);
        // Warm the actual shaders while retaining every draw command until all
        // feature colors are installed. Never render the source/default palette.
        entry.canDraw=()=>entry.ready&&inRadius(tile);
        for(const [i,part] of parts.entries())if(part._model)entry.detachModels.push(warmup.attach(part._model,entry,i));
        if(!entry.detachModels.length)entry.gpuReady=true;
      });
      root.removeUnload=tileset.tileUnload.addEventListener(drop);
      root.removeVisible=tileset.tileVisible.addEventListener(tile=>{
        const entry=entries.get(tile);if(!entry)return;
        entry.visibleFrame=frameNumber;
        if(entry.trees)treeDetail?.visible(entry);
      });
      root.removeFailure=tileset.tileFailed.addEventListener(e=>{failures++;console.warn('Scenery tile unavailable:',e.message);});
      viewer.scene.primitives.add(tileset);
    }catch(e){if(!disposed){error=e.message;failures++;}}
    finally{if(!disposed)loop?.wake();}
  }
  for(const [kind,url] of Object.entries(SOURCES))load(kind,url);
  return {
    setRadius(value){const next=Math.max(0,Number(value)||0);if(next===radius)return;radius=next;for(const shader of shaders())shader.setUniform('u_cameraRadius',radius);},
    setEnabled(value){
      if(enabled===Boolean(value))return;enabled=Boolean(value);
      for(const root of roots)if(root.tileset)root.tileset.show=enabled;
      if(!enabled){worker?.postMessage({type:'cancel'});if(busy)busy.loading=false;busy=undefined;}
      for(const entry of entries.values())entry.visibleFrame=-1;
    },
    setVisible(value){if(visible===Boolean(value))return;visible=Boolean(value);for(const shader of shaders())shader.setUniform('u_layerOpacity',visible?1:0);},
    setHouseAppearance(settings){
      Object.assign(appearance,settings);
      for(const shader of roots.filter(r=>r.kind==='houses').map(r=>r.shader)){
        shader.setUniform('u_houseLights',appearance.lights);shader.setUniform('u_houseAmbient',appearance.ambient);
        const color=C.Color.fromCssColorString(appearance.walls);shader.setUniform('u_houseWalls',new C.Cartesian3(color.red,color.green,color.blue));
      }
    },
    setMaterialDetail(value){materialDetail=Boolean(value);for(const root of roots)if(root.kind==='houses')root.shader.setUniform('u_materialDetail',materialDetail?1:0);},
    *houseParts(radius){
      if(!visible||!enabled)return;
      for(const [tile,entry] of entries){
        if(entry.tile.kind!=='houses'||entry.visibleFrame!==frameNumber||!entry.ready||!entry.gpuReady)continue;
        const sphere=tile.boundingSphere;
        if(C.Cartesian3.distance(viewer.camera.positionWC,sphere.center)<=sphere.radius+radius)yield* entry.parts;
      }
    },
    updateHouse(record){refreshHouse(worker,entries.values(),record);},
    pickHouse(x,y){
      const hit=viewer.scene.pick(new C.Cartesian2(x,y)),picked=hit?.id?.houseFeature??hit;
      for(const entry of entries.values())if(entry.tile.kind==='houses'){
        const part=entry.parts.indexOf(picked?.content),feature=picked?.featureId;
        if(part>=0&&Number.isInteger(feature)){
          entry.identities||=entry.parts.map(p=>Array.from({length:p.featuresLength},(_,i)=>{const f=p.getFeature(i);return f.getProperty('UUID')||f.getProperty('gml:id');}));
          return houseSelection(entry,resolveHouseMembers(entry.identities,part,feature));
        }
      }
    },
    frame(now=performance.now(),walking=false,treeRadius=100){
      if(disposed)return;warmup.frame();frameNumber++;
      const height=viewer.camera.positionCartographic.height;
      for(const root of roots)if(root.tileset){root.tileset.show=enabled&&height<(root.kind==='houses'?30000:15000);root.beginFrame();}
      treeDetail?.begin(entries,frameNumber,now,walking,enabled&&visible,treeRadius,radius);
      if(!enabled)return;
      startWorker();const deadline=performance.now()+1;let count=0;
      for(const entry of entries.values()){
        entry.highlighted=houseBatch?.highlighted;
        if(entry.colors){
          while(entry.part<entry.parts.length&&count<64&&performance.now()<deadline){
            const part=entry.parts[entry.part],rgb=entry.colors[entry.part];
            if(entry.feature>=part.featuresLength){entry.part++;entry.feature=0;continue;}
            const i=entry.feature++;part.getFeature(i).color=C.Color.fromBytes(rgb[i*3],rgb[i*3+1],rgb[i*3+2]);count++;
          }
          if(entry.part===entry.parts.length){entry.colors=undefined;entry.ready=true;}
        }
      }
      if(worker&&!busy){
        const housesReady=!houseBatch||houseBatch.install(worker);
        const next=[...entries].filter(([tile,e])=>(housesReady||e.tile.kind!=='houses')&&inRadius(tile)&&!e.dead&&!e.loading&&!e.colors&&!e.ready&&!(e.retryAt>performance.now())&&e.visibleFrame>=frameNumber-2)
          .sort((a,b)=>C.Cartesian3.distance(viewer.camera.positionWC,a[0].boundingSphere.center)-C.Cartesian3.distance(viewer.camera.positionWC,b[0].boundingSphere.center))[0]?.[1];
        if(next){busy=next;next.loading=true;next.id=++job;worker.postMessage({type:'prepare',id:next.id,tile:next.tile,colorsOnly:true,
          treeDetail:requestTrees&&next.tile.kind==='trees'});}
      }
    },
    get needsFrame(){
      if(!enabled)return false;
      if(roots.some(r=>r.tileset?.show&&!r.tileset.tilesLoaded)||treeDetail?.pending)return true;
      if(warmup.status.mode==='parallel'&&warmup.status.pending)return true;
      for(const e of entries.values()){
        if(e.colors)return true;
        if(!e.ready&&e.visibleFrame===frameNumber&&e.retryAt>performance.now())loop?.wakeAt(e.retryAt);
      }
      return false;
    },
    get ready(){return enabled&&roots.length===2&&roots.every(r=>r.tileset)&&[...entries].some(([tile,e])=>inRadius(tile)&&e.ready&&e.gpuReady&&e.visibleFrame>=frameNumber-2);},
    get status(){
      const visibleEntries=[...entries].filter(([tile,e])=>inRadius(tile)&&e.ready&&e.gpuReady&&e.visibleFrame>=frameNumber-2),shown=visibleEntries.map(([,e])=>e);
      const farthestVisibleMeters=Math.max(0,...visibleEntries.map(([tile])=>Math.max(0,C.Cartesian3.distance(viewer.camera.positionWC,tile.boundingSphere.center)-tile.boundingSphere.radius)));
      return {enabled:true,active:enabled&&roots.some(r=>r.tileset?.show),visible,mode:radius?'flight':'view',radius:radius||null,farthestVisibleMeters,memoryBytes:roots.reduce((n,r)=>n+(r.tileset?.totalMemoryUsageInBytes||0),0),residentTiles:entries.size,readyTiles:shown.length,
        houses:shown.filter(e=>e.tile.kind==='houses').length,trees:shown.filter(e=>e.tile.kind==='trees').length,
        treeDetail:treeDetail?.status,farthestDetailedTreeMeters:treeDetail?.farthestMeters,
        farthestIntermediateTreeMeters:treeDetail?.farthestIntermediateMeters,
        customHouses:[...entries.values()].reduce((n,e)=>n+(e.ready?e.customHouses:0),0),
        pendingColorTiles:[...entries.values()].filter(e=>!e.ready).length,
        selectedTiles:shown.length,preparing:Boolean(busy)||[...entries.values()].some(e=>!e.ready&&e.visibleFrame>=frameNumber-2)||roots.some(r=>!r.tileset?.tilesLoaded),stage:'streaming visible scenery',completed,cached,failures,error,shaders:warmup.status,houseAppearance:{...appearance}};
    },
    dispose(){
      if(disposed)return;disposed=true;worker?.terminate();worker=undefined;
      for(const tile of [...entries.keys()])drop(tile);
      treeDetail?.dispose();warmup.dispose();
      for(const root of roots){root.removeLoad?.();root.removeUnload?.();root.removeVisible?.();root.removeFailure?.();if(root.tileset&&!root.tileset.isDestroyed())viewer.scene.primitives.remove(root.tileset);if(!root.shader.isDestroyed())root.shader.destroy();if(!root.ibl.isDestroyed())root.ibl.destroy();}
    },
  };
}
