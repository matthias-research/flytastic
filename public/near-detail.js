import {houseColorUniforms,houseColorSample} from './house-colors.js';
import {appearanceUniforms} from './house-appearance.js';
import {buildingNoiseTexture,BUILDING_FINISH_GLSL,BUILDING_LIGHTING_GLSL,
  facadeUniform,FACADE_VERTEX,FACADE_FRAGMENT} from './building-appearance.js';
import {COVERAGE_GLSL,TREE_FINISH_GLSL,treeTextureDefine} from './tree-finish.js';
import {DETAIL,TILE_DETAIL,detailNear,regionDistance} from './near-detail-policy.js';
import {createDetailShaderWarmup} from './near-detail-shaders.js';
import {createHouseTextures} from './house-textures.js';
import {resolveHouseMembers,sourceMembers,sameHouseTile} from './house-source.js';

function wallColor(C,value) {
  const color=C.Color.fromCssColorString(value);return new C.Cartesian3(color.red,color.green,color.blue);
}
const emptyCell=C=>new C.Cartesian4(1,1,-1,-1);
export function createSceneryShader(C,kind,appearance,terrain,houseRecord,materialDetail=true,viewMode=false) {
  const clips=terrain?.clips();
  return new C.CustomShader({lightingModel:C.LightingModel.UNLIT,
    ...(kind==='trees'?{
      varyings:{v_treeReference:C.VaryingType.VEC3},
      vertexShaderText:`void vertexMain(VertexInput vsInput,inout czm_modelVertexOutput vsOutput) {
        // Cesium 1.146: recover decoded source coordinates before instancing.
        ProcessedAttributes original;initializeAttributes(original);
        #ifdef USE_DEQUANTIZATION
        dequantizationStage(original);
        #endif
        v_treeReference=original.positionMC;
      }`,
    }:{
      varyings:{v_windowCell:C.VaryingType.VEC2},
      vertexShaderText:FACADE_VERTEX,
    }),
    uniforms:{...(kind==='textured'?houseColorUniforms(C,houseRecord.house,houseRecord.colors,Boolean(houseRecord.atlas)):{}),u_ready:{type:C.UniformType.FLOAT,value:0},u_age:{type:C.UniformType.FLOAT,value:0},u_layerOpacity:{type:C.UniformType.FLOAT,value:1},u_cameraRadius:{type:C.UniformType.FLOAT,value:0},
      ...(kind!=='trees'?{
        ...appearanceUniforms(C,houseRecord?.appearance),
        u_facadeMap:{type:C.UniformType.SAMPLER_2D,value:facadeUniform(C,houseRecord?.house?.facade)},
        u_buildingNoise:{type:C.UniformType.SAMPLER_2D,value:buildingNoiseTexture(C)},
        u_materialDetail:{type:C.UniformType.FLOAT,value:materialDetail?1:0},
        u_houseLights:{type:C.UniformType.FLOAT,value:appearance.lights},
        u_houseAmbient:{type:C.UniformType.FLOAT,value:appearance.ambient},
        u_houseWalls:{type:C.UniformType.VEC3,value:wallColor(C,appearance.walls)},
      }:{}),...(terrain?{
        u_tileOrigin:{type:C.UniformType.VEC3,value:clips.origin},
        u_tileEast:{type:C.UniformType.VEC3,value:clips.east},
        u_tileNorth:{type:C.UniformType.VEC3,value:clips.north},
        ...Object.fromEntries(Array.from({length:TILE_DETAIL.maxGroups*4},(_,i)=>[`u_tile${i}`,{type:C.UniformType.VEC4,value:clips.rectangles[i]||emptyCell(C)}])),
      }:{})},
    fragmentShaderText:`
      ${COVERAGE_GLSL}
      ${kind!=='trees'?BUILDING_FINISH_GLSL+BUILDING_LIGHTING_GLSL+FACADE_FRAGMENT:treeTextureDefine()+TREE_FINISH_GLSL}
      ${terrain?'bool inDetailTile(vec2 p,vec4 r){return p.x>=r.x&&p.y>=r.y&&p.x<=r.z&&p.y<=r.w;}':''}
      void fragmentMain(FragmentInput fsInput,inout czm_modelMaterial material) {
        vec3 world=(czm_inverseView*vec4(fsInput.attributes.positionEC,1.0)).xyz;
        if(u_cameraRadius>0.0&&length(fsInput.attributes.positionEC)>u_cameraRadius)discard;
        ${terrain?`vec3 delta=world-u_tileOrigin;
        vec2 tilePoint=vec2(dot(delta,u_tileEast),dot(delta,u_tileNorth));
        if(!(${Array.from({length:TILE_DETAIL.maxGroups*4},(_,i)=>`inDetailTile(tilePoint,u_tile${i})`).join('||')}))discard;`:''}
        float coverage=u_layerOpacity*u_ready*min(u_age/0.45,1.0)*${terrain||viewMode?'1.0':`(1.0-smoothstep(${DETAIL.fadeStart}.0,${DETAIL.fadeEnd}.0,length(fsInput.attributes.positionEC)))`};
        // Opaque screen-door transition retains depth and avoids transparency sorting.
        float threshold=coverageThreshold();
        if(coverage<threshold)discard;
        vec3 tint=vec3(1.0);
        #ifdef HAS_SELECTED_FEATURE_ID
        SelectedFeature feature;selectedFeatureIdStage(feature,fsInput.featureIds);
        if(feature.color.a<0.01)discard;
        tint=feature.color.rgb;
        #endif
        vec3 color=tint;
        ${kind==='textured'?`
        float untextured=1.0-material.alpha*u_photoTexture;
        ${houseColorSample}
        if(facePaint.a<0.5&&untextured>0.0)base=czm_srgbToLinear(facadeColor(0,length(fsInput.attributes.positionEC)));
        if(facePaint.a>=0.5)base=mix(base,czm_srgbToLinear(u_roofOverride.rgb),u_roofOverride.a);
        color=mix(material.diffuse,base,untextured);`:''}
        ${kind==='houses'?`bool roof=material.diffuse.r>material.diffuse.g*1.5;
        #ifdef HAS_SELECTED_FEATURE_ID
        if(!roof)color=facadeColor(feature.id,length(fsInput.attributes.positionEC));
        #else
        if(!roof)color=u_houseWalls;
        #endif`:''}
        vec3 normal=normalize(mat3(czm_inverseView)*fsInput.attributes.normalEC);
        vec3 up=normalize(world),east=normalize(cross(vec3(0,0,1),up)),north=cross(up,east);
        vec3 local=vec3(dot(normal,east),dot(normal,north),dot(normal,up));
        ${kind!=='trees'?`
        float shade=buildingLight(local,u_houseAmbient,u_houseLights);
        vec3 offset=mat3(czm_model)*fsInput.attributes.positionMC;
        vec3 surfacePosition=vec3(dot(offset,east),dot(offset,north),dot(offset,up));
        float finish=1.0;
        if(u_materialDetail>0.5${kind==='textured'?'&&untextured>0.001':''}){
          float distanceToEye=length(fsInput.attributes.positionEC);
          finish=abs(local.z)<0.3?facadeFinish(surfacePosition,local,distanceToEye):roofFinish(surfacePosition.xy,distanceToEye);
          ${kind==='textured'?'finish=mix(1.0,finish,untextured);':''}
        }`:
        `if(color.b>239.5/255.0&&color.b<1.0){
          if(threshold<(color.b*255.0-239.0)/16.0)discard;
          color=sourceTreeColor(color);
        }
        color=treeFinish(color,v_treeReference,fsInput.attributes.normalEC,fsInput.attributes.positionEC);float shade=1.0;`}
        // HIGHLIGHT preserves the source red/yellow roof classification above.
        // Undo Cesium's later feature multiplication (same pinned adapter as SwissExplorer).
        ${kind==='textured'?'material.diffuse=color*shade*finish;':kind==='houses'?`#ifdef HDR
        material.diffuse=czm_srgbToLinear(color*finish)*shade/max(czm_gammaCorrect(tint),vec3(0.0001));
        #else
        material.diffuse=czm_srgbToLinear(color*finish/max(tint,vec3(0.0001)))*shade;
        #endif`:`#ifdef HDR
        material.diffuse=czm_srgbToLinear(color*shade)/max(czm_gammaCorrect(tint),vec3(0.0001));
        #else
        material.diffuse=czm_srgbToLinear(color*shade/max(tint,vec3(0.0001)));
        #endif`}
        material.alpha=1.0;
      }`});
}
const leaves=content=>content.innerContents?.length?content.innerContents.flatMap(leaves):[content];

// This adapter owns every request, worker, primitive, callback and Blob it adds.
// It never changes Cesium prototypes or the global request scheduler.
export function createNearDetail(C,viewer,{workerFactory=()=>new Worker(new URL('./near-detail-worker.js',import.meta.url),{type:'module',credentials:'same-origin'}),warmupFactory=createDetailShaderWarmup,terrain,excludeHouse,materialDetail=true}={}) {
  const entries=new Map(),failed=new Map();
  const appearance={lights:1,ambient:1,walls:'#e9e7e2'};
  let visible=true,cameraRadius=0;
  const warmup=warmupFactory(C,viewer);
  const textures=createHouseTextures(C,viewer,record=>{const shader=createSceneryShader(C,'textured',appearance,terrain,record,materialDetail);shader.setUniform('u_layerOpacity',visible?1:0);shader.setUniform('u_cameraRadius',cameraRadius);return shader;},warmup,excludeHouse);
  let worker,disposed=false,active=false,selection=0,job=0,busy,center,lastNow=0,nextSelect=0,nextAdmission=0,cooldown=0;
  let selected=[],selecting=false,error='',completed=0,cached=0,failures=0,clearance,stage='waiting';
  let requestedGroupKey='',selectedGroupKey='',clipSignature='';
  function applyCellClips() {
    const clips=terrain.clips();
    if(clips.signature!==clipSignature) {
      clipSignature=clips.signature;
      for(const entry of entries.values())for(const shader of [entry.shader,...(entry.customModels||[]).map(m=>m.shader)].filter(s=>s&&!s.isDestroyed())) {
        shader.setUniform('u_tileOrigin',clips.origin);shader.setUniform('u_tileEast',clips.east);shader.setUniform('u_tileNorth',clips.north);
        for(let i=0;i<TILE_DETAIL.maxGroups*4;i++)shader.setUniform(`u_tile${i}`,clips.rectangles[i]||emptyCell(C));
      }
    }
    return clips.rectangles.length>0;
  }
  function drop(entry) {
    entry.dead=true;entry.removeLoad?.();entry.removeFailure?.();
    textures.drop(entry);
    for(const detach of entry.detachModels||[])detach();
    if(entry.tileset&&!entry.tileset.isDestroyed()){cancel(entry.tileset.root);viewer.scene.primitives.remove(entry.tileset);}
    if(entry.shader&&!entry.shader.isDestroyed())entry.shader.destroy();
    if(entry.ibl&&!entry.ibl.isDestroyed())entry.ibl.destroy();
    if(entry.blob)URL.revokeObjectURL(entry.blob);
    entries.delete(entry.tile.url);
  }
  function cancel(tile) {if(tile._request)tile.cancelRequests();for(const child of tile.children||[])cancel(child);}
  function stop() {
    worker?.terminate();worker=undefined;busy=undefined;selected=[];selecting=false;center=undefined;stage='waiting';selection++;
    terrain?.setActive(false);requestedGroupKey=selectedGroupKey='';clipSignature='';
    for(const entry of [...entries.values()])drop(entry);
    failed.clear();
  }
  function fail(message) {failures++;error=message;}
  function startWorker() {
    worker=workerFactory();
    worker.onerror=event=>{fail(event.message||'Near-ground worker unavailable');stop();cooldown=performance.now()+30000;};
    worker.onmessage=({data})=>{
      if(disposed)return;
      if(data.type==='progress'){stage=data.stage;return;}
      if(data.type==='selection') {
        if(data.id!==selection)return;
        selecting=false;
        if(data.error){fail(data.error);center=undefined;requestedGroupKey='';nextSelect=performance.now()+30000;return;}
        stage='selected';selected=terrain?data.tiles:data.tiles.sort((a,b)=>a.distance-b.distance);
        if(terrain){terrain.setCoverage(data.groups);selectedGroupKey=requestedGroupKey;}
        const wanted=new Set(selected.map(t=>t.url));
        for(const entry of [...entries.values()])if(!wanted.has(entry.tile.url))drop(entry);
        if(busy&&!wanted.has(busy.tile.url)){worker.postMessage({type:'cancel'});busy=undefined;}
      }
      if(data.type==='prepared') {
        const entry=busy;if(!entry||data.id!==entry.id)return;
        if(data.error){fail(data.error);failed.set(entry.tile.url,performance.now()+30000);busy=undefined;return;}
        error='';if(data.cached)cached++;
        if(terrain)entry.canDraw=applyCellClips;
        entry.customModels=[];entry.colors=data.colors;entry.facades=data.facades;entry.blob=URL.createObjectURL(new Blob([data.buffer],{type:'application/octet-stream'}));
        entries.set(entry.tile.url,entry);
        install(entry).catch(e=>{if(!entry.dead){fail(e.message);failed.set(entry.tile.url,performance.now()+30000);drop(entry);}}).finally(()=>{if(busy===entry)busy=undefined;});
      }
    };
  }
  async function install(entry) {
    const tile=entry.tile;entry.shader=createSceneryShader(C,tile.kind,appearance,terrain,undefined,materialDetail);entry.shader.setUniform('u_layerOpacity',visible?1:0);entry.shader.setUniform('u_cameraRadius',cameraRadius);
    entry.ibl=new C.ImageBasedLighting({imageBasedLightingFactor:new C.Cartesian2(0,0)});
    // These models use our UNLIT photo shader. Cesium 1.146 otherwise generates
    // an unused BRDF lookup texture even when both IBL factors are zero, forcing
    // synchronous shader compilation during the first model update. Disable
    // only this owned lighting instance, along with its unused environment map.
    entry.ibl.update=()=>{};
    // Only this source leaf is exposed to Cesium. Its nationwide hierarchy is
    // parsed in our worker, never expanded into main-thread tile objects.
    // Cesium culls the entire tileset using the top-level error before visiting
    // even a leaf root. Keep that enclosing error nonzero; the actual leaf is 0.
    const manifest={asset:{version:'1.0',gltfUpAxis:tile.upAxis},geometricError:1000,
      root:{boundingVolume:tile.boundingVolume,transform:tile.frame,geometricError:0,refine:'REPLACE',content:{uri:entry.blob}}};
    const tileset=await C.Cesium3DTileset.fromUrl(`data:application/json,${encodeURIComponent(JSON.stringify(manifest))}`,{
      customShader:entry.shader,shadows:C.ShadowMode.DISABLED,colorBlendMode:C.Cesium3DTileColorBlendMode.HIGHLIGHT,
      imageBasedLighting:entry.ibl,environmentMapOptions:{enabled:false},
      cacheBytes:DETAIL.maxBytes,maximumCacheOverflowBytes:DETAIL.maxBytes,maximumScreenSpaceError:16,
      cullRequestsWhileMoving:false,foveatedScreenSpaceError:false,preloadWhenHidden:false,
      credit:'© swisstopo',enableCollision:false,
    });
    if(disposed||entry.dead){tileset.destroy();return;}
    entry.tileset=tileset;entry.created=performance.now();
    if(terrain) {
      // Whole-cell coverage includes geometry outside the camera frustum. Warm
      // these owned leaf models too; actual draws stay clipped to ground cells.
      const update=tileset.root.updateVisibility;
      tileset.root.updateVisibility=function(...args){update.apply(this,args);this._visible=true;this._inRequestVolume=true;};
    }
    entry.removeLoad=tileset.tileLoad.addEventListener(tile=>{
      entry.parts=leaves(tile.content);entry.part=0;entry.feature=0;
      entry.gpuPending=new Set();entry.detachModels=[];
      entry.onGpuReady=()=>{entry.born=performance.now();entry.shader.setUniform('u_age',0);};
      for(const [i,part] of entry.parts.entries()) {
        if(!part._model){entry.invalid=true;fail('Unsupported detail model');return;}
        entry.detachModels.push(warmup.attach(part._model,entry,i));
      }
      if(entry.parts.length!==entry.colors.length||entry.parts.some((p,i)=>p.featuresLength*3!==entry.colors[i]?.length)) {
        fail('Detail feature/color mismatch');failed.set(entry.tile.url,performance.now()+30000);entry.invalid=true;
      }
    });
    entry.removeFailure=tileset.tileFailed.addEventListener(e=>{fail(e.message);entry.invalid=true;failed.set(entry.tile.url,performance.now()+30000);});
    viewer.scene.primitives.add(tileset);
  }
  return {
    setRadius(value){cameraRadius=Math.max(0,Number(value)||0);for(const entry of entries.values())for(const shader of [entry.shader,...(entry.customModels||[]).map(m=>m.shader)].filter(s=>s&&!s.isDestroyed()))shader.setUniform('u_cameraRadius',cameraRadius);},
    setVisible(value){visible=Boolean(value);for(const entry of entries.values())for(const shader of [entry.shader,...(entry.customModels||[]).map(m=>m.shader)].filter(s=>s&&!s.isDestroyed()))shader.setUniform('u_layerOpacity',visible?1:0);},
    *houseParts(radius){
      if(!visible||!active)return;
      const {longitude,latitude}=viewer.camera.positionCartographic;
      for(const entry of entries.values()){
        if(entry.tile.kind!=='houses'||!entry.ready||!entry.terrainReady||entry.gpuPending?.size)continue;
        if(regionDistance(entry.tile.boundingVolume.region,longitude,latitude)<=radius)yield* entry.parts;
      }
    },
    pickHouse(x,y) {
      const hit=viewer.scene.pick(new C.Cartesian2(x,y)),picked=hit?.id?.houseFeature??hit;
      const customSource=picked?.id?.houseSource;
      for(const entry of entries.values())if(entry.tile.kind==='houses'&&entry.parts) {
        const part=customSource&&sameHouseTile({tile:entry.tile},customSource)?customSource.part:entry.parts.indexOf(picked?.content);
        const feature=customSource?customSource.feature:picked?.featureId;
        if(part>=0&&Number.isInteger(feature)) {
          entry.houseIdentities||=entry.parts.map(p=>Array.from({length:p.featuresLength},(_,i)=>{const f=p.getFeature(i);return f.getProperty('UUID')||f.getProperty('gml:id');}));
          return {tile:entry.tile,...resolveHouseMembers(entry.houseIdentities,part,feature)};
        }
      }
      return customSource;
    },
    setMaterialDetail(enabled){
      materialDetail=Boolean(enabled);
      for(const entry of entries.values())if(entry.tile.kind==='houses')for(const shader of [entry.shader,...(entry.customModels||[]).map(m=>m.shader)].filter(s=>s&&!s.isDestroyed()))shader.setUniform('u_materialDetail',materialDetail?1:0);
    },
    setHouseAppearance(settings) {
      if(disposed)return;
      if(Number.isFinite(settings.lights))appearance.lights=Math.max(0,Math.min(3,settings.lights));
      if(Number.isFinite(settings.ambient))appearance.ambient=Math.max(0,Math.min(2,settings.ambient));
      if(/^#[0-9a-f]{6}$/i.test(settings.walls))appearance.walls=settings.walls;
      for(const entry of entries.values())if(entry.tile.kind==='houses'&&entry.shader)for(const shader of [entry.shader,...entry.customModels.map(m=>m.shader)].filter(s=>!s.isDestroyed())) {
        shader.setUniform('u_houseLights',appearance.lights);
        shader.setUniform('u_houseAmbient',appearance.ambient);
        shader.setUniform('u_houseWalls',wallColor(C,appearance.walls));
      }
    },
    frame(now) {
      if(disposed)return;
      warmup.frame();
      if(lastNow&&now-lastNow>50)cooldown=Math.max(cooldown,now+750);lastNow=now;
      const camera=viewer.camera.positionCartographic,ground=viewer.scene.globe.getHeight(camera);clearance=Number.isFinite(ground)?camera.height-ground:undefined;
      const near=detailNear(clearance,active);
      terrain?.setActive(near);
      if(!near){if(active||worker)stop();active=false;return;}
      active=true;
      if(!worker&&now<cooldown)return;
      if(!worker)try{startWorker();}catch(e){fail(e.message);cooldown=now+30000;return;}
      const position=[camera.longitude,camera.latitude,camera.heading??viewer.camera.heading??0,camera.pitch??viewer.camera.pitch??0];
      const volume=terrain?undefined:viewer.camera.frustum.computeCullingVolume(viewer.camera.positionWC,viewer.camera.directionWC,viewer.camera.upWC);
      const groupKey=terrain?.selectionKey;
      if(terrain&&!groupKey&&(selected.length||selecting||requestedGroupKey)){selected=[];selection++;selecting=false;requestedGroupKey=selectedGroupKey='';worker.postMessage({type:'cancel'});busy=undefined;for(const entry of [...entries.values()])drop(entry);}
      const needsSelection=terrain?Boolean(groupKey&&requestedGroupKey!==groupKey):!center||Math.hypot((position[0]-center[0])*Math.cos(position[1]),position[1]-center[1])*6378137>180||Math.abs(position[2]-center[2])>.2||Math.abs(position[3]-center[3])>.2;
      if(!selecting&&now>=nextSelect&&needsSelection) {
        center=position;selecting=true;nextSelect=now+1000;
        const planes=volume?.planes?.map(p=>[p.x,p.y,p.z,p.w]);requestedGroupKey=groupKey;
        worker.postMessage({type:'select',id:++selection,longitude:position[0],latitude:position[1],planes,regions:terrain?.regions});
      }
      for(const [url,retry] of failed)if(retry<=now)failed.delete(url);
      for(const entry of [...entries.values()]) {
        if(!terrain&&entry.bounds&&volume.computeVisibility(entry.bounds)===C.Intersect.OUTSIDE&&!entry.ready){drop(entry);continue;}
        if(entry.invalid||entry.created&&now-entry.created>10000&&!entry.parts){failed.set(entry.tile.url,now+30000);drop(entry);}
      }
      if(!busy&&(!terrain||selectedGroupKey===groupKey)&&now>=cooldown&&now>=nextAdmission&&![...entries.values()].some(e=>!e.parts||!e.ready||e.gpuPending?.size)) {
        const tile=selected.find(t=>{
          if(entries.has(t.url)||failed.get(t.url)>now)return false;
          if(terrain)return true;
          if(regionDistance(t.boundingVolume.region,...position)>DETAIL.radius)return false;
          const r=t.boundingVolume.region;
          t.bounds ||= C.OrientedBoundingBox.fromRectangle(new C.Rectangle(...r.slice(0,4)),r[4],r[5]);
          return volume.computeVisibility(t.bounds)!==C.Intersect.OUTSIDE;
        });
        if(tile){busy={id:++job,tile,bounds:tile.bounds};nextAdmission=now+(terrain?60:180);worker.postMessage({type:'prepare',id:busy.id,tile:{...tile,bounds:undefined}});}
      }
      terrain?.updateReady(url=>{const entry=entries.get(url);return Boolean(entry?.ready&&!entry.gpuPending?.size);});
      // One millisecond / 64 features total per frame, shared by all tiles.
      const deadline=performance.now()+1;let applied=0;
      for(const entry of entries.values()) {
        if(entry.parts&&!entry.ready) {
          while(entry.part<entry.parts.length&&applied<64&&performance.now()<deadline) {
            const part=entry.parts[entry.part],rgb=entry.colors[entry.part];
            if(entry.feature>=part.featuresLength){entry.part++;entry.feature=0;continue;}
            const i=entry.feature++;part.getFeature(i).color=C.Color.fromBytes(rgb[i*3],rgb[i*3+1],rgb[i*3+2]);applied++;
          }
          if(entry.part===entry.parts.length){entry.ready=true;entry.born=now;entry.colors=null;entry.shader.setUniform('u_ready',1);completed++;}
        }
        if(entry.ready) {
          if(excludeHouse&&!entry.excluded&&entry.tile.url===excludeHouse.tile.url&&JSON.stringify(entry.tile.frame)===JSON.stringify(excludeHouse.tile.frame)) {
            for(const member of sourceMembers(excludeHouse)){const part=entry.parts[member.part];if(part&&member.feature<part.featuresLength)part.getFeature(member.feature).color=new C.Color(1,1,1,0);}entry.excluded=true;
          }
          if(entry.tile.kind==='houses'&&!entry.customStarted)textures.attach(entry).catch(e=>console.warn(e));
          const allowed=entry.canDraw?.()!==false;
          if(allowed&&!entry.terrainReady)entry.born=now;
          entry.terrainReady=allowed;entry.shader.setUniform('u_age',allowed?(now-entry.born)/1000:0);
          for(const owned of entry.customModels||[])if(!owned.shader.isDestroyed()) {
            owned.shader.setUniform('u_ready',owned.ready?1:0);owned.shader.setUniform('u_age',allowed?(now-entry.born)/1000:0);
          }
        }
      }
    },
    get status(){const terrainStatus=terrain?.status;return {enabled:true,active,mode:'flight',radius:cameraRadius||DETAIL.radius,clearance,residentTiles:entries.size,readyTiles:[...entries.values()].filter(e=>e.ready&&e.terrainReady&&!e.gpuPending?.size).length,
      houses:[...entries.values()].filter(e=>e.ready&&e.terrainReady&&!e.gpuPending?.size&&e.tile.kind==='houses').length,trees:[...entries.values()].filter(e=>e.ready&&e.terrainReady&&!e.gpuPending?.size&&e.tile.kind==='trees').length,
      customHouses:[...entries.values()].reduce((n,e)=>n+(e.customModels||[]).filter(m=>m.ready).length,0),
      selectedTiles:selected.length,preparing:Boolean(busy),stage,completed,cached,failures,error:error||terrainStatus?.error||'',shaders:warmup.status,houseAppearance:{...appearance},terrain:terrainStatus};},
    dispose(){disposed=true;stop();warmup.dispose();textures.dispose();},
  };
}
