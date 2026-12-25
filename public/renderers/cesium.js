import { swissToWgs,wgsToSwiss } from '../swiss-coordinates.js';
import { TERRAIN_URL } from '../models.js';
import { createSurfaceProvider } from '../surface-provider.js';
import { createFlightTerrain } from '../flight-terrain.js';
import { snowGLSL } from '../snow.js';
import { withTerrainNormals } from '../terrain-normals.js';
import {configureAmbientOcclusion} from '../ambient-occlusion.js';
import {flightDetailRadius} from '../near-detail-policy.js';
import {createOsmOverlay} from './osm.js';
import {createHouseBatch} from '../house-overrides.js';
import {createHouseNumbers} from '../house-numbers.js';
import {createLabelVisibility} from './label-visibility.js';
import {scenePixelRatio} from '../rendering.js';
import {createSkyBox,loadSky} from './sky.js';

let cesiumReady;
function loadCesium() {
  if(!cesiumReady)cesiumReady=new Promise((resolve,reject)=>{
    window.CESIUM_BASE_URL='/vendor/cesium/';
    const css=document.createElement('link');css.rel='stylesheet';css.href='/vendor/cesium/Widgets/widgets.css';document.head.append(css);
    const script=document.createElement('script');script.src='/vendor/cesium/Cesium.js';
    script.onload=()=>resolve(window.Cesium);script.onerror=()=>reject(Error('Cesium is unavailable. Run npm install, then restart the server.'));
    document.head.append(script);
  });
  return cesiumReady;
}

// Depth-test each complete label at its world anchor. Only participate
// in visual passes so the labels cannot intercept house picking.
function createWalkLabels(C,scene){
  class WalkLabelCollection extends C.BillboardCollection {
    update(frameState){
      if(frameState.passes.render)super.update(frameState);
    }
  }
  const sprites=new Map();
  let collection;
  function dispose(){
    if(collection)scene.primitives.remove(collection);
    collection=undefined;sprites.clear();
  }
  return {
    begin(){
      // Cesium retains atlas entries for the life of the collection.
      if(sprites.size>128)dispose();
      for(const sprite of sprites.values())sprite.show=false;
    },
    place(id,p,altitude,width,height,bottom,paint){
      const dpr=Math.min(devicePixelRatio,2),key=id+'/'+dpr;
      let sprite=sprites.get(key);
      const position=C.Cartesian3.fromDegrees(p.longitude,p.latitude,altitude*1000);
      if(!sprite){
        const image=document.createElement('canvas');
        image.width=Math.ceil(width*dpr);image.height=Math.ceil(height*dpr);
        const ctx=image.getContext('2d');ctx.scale(image.width/width,image.height/height);
        paint(ctx,width/2,height-bottom);
        collection??=scene.primitives.add(new WalkLabelCollection({scene}));
        sprite=collection.add({position,image,width,height,disableDepthTestDistance:0,
          horizontalOrigin:C.HorizontalOrigin.CENTER,verticalOrigin:C.VerticalOrigin.BOTTOM,
          pixelOffset:new C.Cartesian2(0,bottom)});
        sprites.set(key,sprite);
      }
      sprite.position=position;sprite.show=true;
    },
    dispose,
  };
}

export function createRenderer({canvas,host,credits,rendering,loop}) {
  let C,viewer,loading=0,lastGlCheck=0,glError=0,renderError='',providerErrors=0;
  let groundSampler,surfaceProvider,base,flattened;
  let snowMaterial,osm,houseNumbers,labelVisibility,walkLabels;
  let houseBatch,highlighted,detail,viewDetail,viewShown=false,flightControlled=false,detailEnabled=false,detailGeneration=0,detailError='',disposed=false;
  let detailSurface=false,detailTerrain;
  let flightRadius=800,treeRadius=100;
  let houseAppearance={lights:1,ambient:1,walls:'#e9e7e2'};
  let occlusion,materialDetail=true;
  let terrainRevision=0;
  let walking=false;
  // Walk uses bare ground so baked tree canopies and roofs cannot lift the camera.
  const groundOnly=()=>walking||(detailEnabled?(!detailSurface||!flightControlled):flattened);
  function applyTerrain() {
    const flat=groundOnly();
    detailTerrain?.setViewMode(!flightControlled);
    // The flight terrain captures this provider while map mode still uses flat ground.
    if((!flat||(detailEnabled&&detailSurface))&&!surfaceProvider)surfaceProvider=withTerrainNormals(C,createSurfaceProvider(C,base));
    const target=flat?base:(detailTerrain?.provider||surfaceProvider);
    if(viewer.terrainProvider!==target){groundSampler.clear();viewer.terrainProvider=target;connectSnowImagery();}
  }
  const errors=new Map();
  function connectSnowImagery() {
    if(viewer.scene.globe.material!==snowMaterial)return;
    // Cesium 1.146's globe Material input omits imagery color. Pass the color
    // already sampled by GlobeFS into our material, before its normal blending.
    // Reapply after material/provider changes, which rebuild these sources.
    const sources=viewer.scene.globe._surfaceShaderSet.baseFragmentShaderSource.sources;
    const call='czm_material material = czm_getMaterial(materialInput);';
    const bridge='flytasticSnowPhoto = color.rgb;';
    const index=sources.findIndex(source=>source.includes(call));
    if(index<0)throw Error('Cesium globe shader changed: snow imagery integration needs updating.');
    if(!sources[index].includes(bridge))sources[index]=sources[index].replace(call,`${bridge}\n    ${call}`);
  }
  function report(layer,error) {
    providerErrors++;
    if(error.timesRetried<2)error.retry=true;
    errors.set(layer,`${layer}: ${error.message}`);console.warn(errors.get(layer));
  }
  return {
    id:'cesium',
    async init({flattened:flat}) {
      flattened=flat;
      C=await loadCesium();C.Ion.defaultAccessToken='';
      canvas.hidden=true;host.hidden=false;
      viewer=new C.Viewer(host,{
        baseLayer:false,baseLayerPicker:false,geocoder:false,homeButton:false,sceneModePicker:false,
        navigationHelpButton:false,animation:false,timeline:false,fullscreenButton:false,infoBox:false,selectionIndicator:false,
        creditContainer:credits,useDefaultRenderLoop:false,shouldAnimate:false,
        useBrowserRecommendedResolution:false,msaaSamples:rendering.antialiasing?4:1,
        contextOptions:{webgl:{alpha:false,antialias:rendering.antialiasing}},showRenderLoopErrors:false,
        skyBox:false,skyAtmosphere:false,
      });
      viewer.scene.screenSpaceCameraController.enableInputs=false;
      occlusion=configureAmbientOcclusion(C,viewer,{enabled:rendering.ao});
      viewer.scene.backgroundColor=new C.Color(.56,.68,.73,1);
      loadSky(image=>{
        if(disposed)return;
        viewer.scene.skyBox=createSkyBox(C,viewer.scene.context,image);
        loop.wake();
      });
      viewer.scene.globe.baseColor=new C.Color(.56,.68,.73,1);
      viewer.scene.globe.depthTestAgainstTerrain=true;
      viewer.scene.globe.maximumScreenSpaceError=2;
      viewer.scene.globe.tileCacheSize=256;
      // Cesium interpolates the terrain's vertex normals across each triangle.
      snowMaterial=new C.Material({fabric:{type:'FlytasticSnow',uniforms:{snowLine:1600},source:`
        ${snowGLSL}
        vec3 flytasticSnowPhoto;
        czm_material czm_getMaterial(czm_materialInput inputData) {
          czm_material result=czm_getDefaultMaterial(inputData);
          vec3 eyePosition=-inputData.positionToEyeEC;
          vec3 worldPosition=(czm_inverseView*vec4(eyePosition,1.0)).xyz;
          vec3 up=czm_viewRotation*normalize(worldPosition);
          float upFacing=clamp(dot(normalize(inputData.normalEC),up),0.0,1.0);
          vec4 snow=snowAppearance(flytasticSnowPhoto,snowCoverage(inputData.height,upFacing,worldPosition,snowLine,flytasticSnowPhoto));
          result.diffuse=snow.rgb;
          result.alpha=snow.a;
          return result;
        }
      `}});
      viewer.scene.globe.cartographicLimitRectangle=C.Rectangle.fromDegrees(5.5,45.4,11.1,48.1);
      viewer.scene.globe.tileLoadProgressEvent.addEventListener(count=>{loading=count;if(count===0)errors.clear();});
      viewer.scene.renderError.addEventListener((scene,error)=>{renderError=error.message;});
      const imagery=new C.UrlTemplateImageryProvider({
        url:'https://wmts.geo.admin.ch/1.0.0/ch.swisstopo.swissimage/default/current/3857/{z}/{x}/{y}.jpeg',
        // Allow SWISSIMAGE's full 10 cm imagery near the camera; Cesium still
        // selects coarser levels for distant terrain.
        tilingScheme:new C.WebMercatorTilingScheme(),maximumLevel:20,
        rectangle:C.Rectangle.fromDegrees(5.140242,45.398181,11.47757,48.230651),credit:'© swisstopo',
      });
      imagery.errorEvent.addEventListener(error=>report('Imagery',error));
      viewer.imageryLayers.addImageryProvider(imagery);
      base=withTerrainNormals(C,await C.CesiumTerrainProvider.fromUrl(TERRAIN_URL,{credit:'© swisstopo',requestVertexNormals:true}));
      surfaceProvider=flattened?null:withTerrainNormals(C,createSurfaceProvider(C,base));
      viewer.terrainProvider=surfaceProvider??base;
      viewer.terrainProvider.errorEvent.addEventListener(error=>report('Terrain',error));
      groundSampler=createFlightTerrain(C,viewer,base,loop);
      labelVisibility=createLabelVisibility(C,viewer);
      osm=createOsmOverlay(C,viewer,loop.wake);
    },
    get needsFrame(){
      return !viewer.scene.globe.tilesLoaded||viewer.scene._renderRequested||osm.building||
        viewDetail?.needsFrame||(detailSurface&&detail?.needsFrame);
    },
    get terrainRevision(){return terrainRevision;},
    get routeRevision(){return osm.labelRevision;},
    updateHouseNumbers(now){
      if(!houseNumbers)return false;
      const layer=viewShown?viewDetail:detail,radius=flightControlled?Math.min(flightRadius,300):300;
      const clips=!viewShown&&detailSurface?detailTerrain?.clips():undefined;
      houseNumbers.update(now,new Set(layer?.houseParts(radius)),radius,clips);
      return true;
    },
    get houseNumbersChanged(){return houseNumbers?.dirty;},
    setOsm(...options){osm.set(...options);},
    get labelRoutes(){return osm.labelRoutes;},
    get walkLabels(){return walkLabels;},
    setHouseNumbers(enabled){
      if(enabled)houseNumbers??=createHouseNumbers(C,viewer,loop);
      else{houseNumbers?.dispose();houseNumbers=undefined;}
    },
    layoutHouseNumbers(ctx,now,width,height,blocked,limit){
      if(!houseNumbers)return;
      return houseNumbers.frame(ctx,now,width,height,blocked,limit);
    },
    setWinter(enabled,line) {
      snowMaterial.uniforms.snowLine=line;
      const material=enabled?snowMaterial:undefined;
      if(viewer.scene.globe.material!==material){viewer.scene.globe.material=material;connectSnowImagery();}
    },
    setFlattened(flat) {
      if(flat===flattened)return;
      flattened=flat;
      applyTerrain();
    },
    setNearDetail(enabled,surface=detailSurface) {
      detail?.dispose();detail=undefined;viewDetail?.dispose();viewDetail=undefined;viewShown=false;detailTerrain?.dispose();detailTerrain=undefined;detailSurface=Boolean(surface);
      detailEnabled=Boolean(enabled);const generation=++detailGeneration;
      detailError='';applyTerrain();
      if(!enabled)return;
      if(!houseBatch){houseBatch=createHouseBatch();houseBatch.ready.then(loop.wake);}
      houseBatch.highlighted=highlighted;
      Promise.all([import('../near-detail.js'),detailSurface?import('../tile-detail-terrain.js'):null,import('../view-detail.js')]).then(([module,surfaceModule,viewModule])=>{
        if(!disposed&&detailEnabled&&generation===detailGeneration){
          if(surfaceModule){detailTerrain=surfaceModule.createTileDetailTerrain(C,viewer,base,surfaceProvider);applyTerrain();}
          detail=module.createNearDetail(C,viewer,{houseBatch,terrain:detailTerrain,materialDetail,loop});detail.setHouseAppearance(houseAppearance);detail.setRadius(flightRadius);
          viewDetail=viewModule.createViewDetail(C,viewer,{houseBatch,enabled:!flightControlled||!detailSurface,materialDetail,loop});viewDetail.setHouseAppearance(houseAppearance);viewDetail.setRadius(flightControlled?flightRadius:0);
        }
      }).catch(e=>{if(generation===detailGeneration)detailError=e.message;}).finally(loop.wake);
    },
    setFlightControlled(value,walk=false){
      if(flightControlled===Boolean(value)&&walking===walk)return;
      flightControlled=Boolean(value);walking=walk;applyTerrain();
    },
    setFlightRadius(value){flightRadius=flightDetailRadius(value);detail?.setRadius(flightRadius);viewDetail?.setRadius(flightControlled?flightRadius:0);},
    setTreeRadius(value){treeRadius=value;},
    setHouseAppearance(settings) {houseAppearance={...houseAppearance,...settings};detail?.setHouseAppearance(houseAppearance);viewDetail?.setHouseAppearance(houseAppearance);},
    setMaterialDetail(enabled){materialDetail=Boolean(enabled);detail?.setMaterialDetail(materialDetail);viewDetail?.setMaterialDetail(materialDetail);},
    setAmbientOcclusion(enabled){occlusion?.setEnabled(enabled);},
    setAntialiasing(enabled){viewer.scene.msaaSamples=enabled?4:1;},
    get ambientOcclusion(){return occlusion?.status;},
    highlightHouse(triangles) {
      loop.wake();
      viewer.entities.removeById('selected-house');
      for(const entity of [...viewer.entities.values])if(entity.id.startsWith('selected-house:'))viewer.entities.remove(entity);
      if(!triangles)return;
      const edges=new Map(),key=p=>p.map(v=>Math.round(v*100)).join(',');
      for(const t of triangles){const a=new C.Cartesian3(...t.points[0]),b=new C.Cartesian3(...t.points[1]),c=new C.Cartesian3(...t.points[2]);
        const n=C.Cartesian3.normalize(C.Cartesian3.cross(C.Cartesian3.subtract(b,a,new C.Cartesian3()),C.Cartesian3.subtract(c,a,new C.Cartesian3()),new C.Cartesian3()),new C.Cartesian3());
        for(let i=0;i<3;i++){const p=t.points[i],q=t.points[(i+1)%3],k=[key(p),key(q)].sort().join('|');const edge=edges.get(k);if(edge)edge.normals.push(n);else edges.set(k,{p,q,normals:[n]});}}
      let i=0;for(const edge of edges.values())if(edge.normals.length===1||edge.normals.some(n=>Math.abs(C.Cartesian3.dot(n,edge.normals[0]))<.99))viewer.entities.add({id:`selected-house:${i++}`,polyline:{positions:[edge.p,edge.q].map(p=>new C.Cartesian3(...p)),width:4,material:C.Color.YELLOW,arcType:C.ArcType.NONE}});
    },
    highlightChanges(keys){
      loop.wake();
      highlighted=keys;
      if(houseBatch)houseBatch.highlighted=keys;
    },
    updateHouse(record){
      if(!houseBatch?.update(record))return;
      for(const layer of [detail,viewDetail])layer?.updateHouse(record);
    },
    pickHouse(x,y){return viewShown?viewDetail?.pickHouse(x,y):detail?.pickHouse(x,y);},
    editorView(x,y){const array=p=>[p.x,p.y,p.z],ray=viewer.camera.getPickRay(new C.Cartesian2(x,y));return {position:array(viewer.camera.positionWC),direction:array(viewer.camera.directionWC),up:array(viewer.camera.upWC),rayDirection:array(ray.direction)};},
    prepare:(east,north)=>groundSampler.prepare(east,north),
    ground:(east,north)=>groundSampler.ground(east,north),
    labelGround:p=>viewer.scene.globe.getHeight(C.Cartographic.fromDegrees(p.longitude,p.latitude))/1000,
    labelAltitudes:places=>labelVisibility.check(places),
    projectLabel(p,height) {
      const position=C.Cartesian3.fromDegrees(p.longitude,p.latitude,height*1000);
      const delta=C.Cartesian3.subtract(position,viewer.camera.positionWC,new C.Cartesian3());
      if(C.Cartesian3.dot(delta,viewer.camera.directionWC)<=viewer.camera.frustum.near)return;
      return C.SceneTransforms.worldToWindowCoordinates(viewer.scene,position);
    },
    labelVisible(p,height) {
      const position=C.Cartesian3.fromDegrees(p.longitude,p.latitude,height*1000),origin=viewer.camera.positionWC;
      const delta=C.Cartesian3.subtract(position,origin,new C.Cartesian3()),distance=C.Cartesian3.magnitude(delta);
      const ray=new C.Ray(origin,C.Cartesian3.normalize(delta,delta));
      const hit=viewer.scene.globe.pick(ray,viewer.scene);
      return !hit||C.Cartesian3.distance(origin,hit)>=distance-25;
    },
    reset(){},
    pickTerrain(x,y) {
      const ray=viewer.camera.getPickRay(new C.Cartesian2(x,y));
      const hit=ray&&viewer.scene.globe.pick(ray,viewer.scene);if(!hit)return;
      const point=C.Cartographic.fromCartesian(hit),[east,north]=wgsToSwiss(C.Math.toDegrees(point.longitude),C.Math.toDegrees(point.latitude));
      return [east/1000,point.height/1000,-north/1000];
    },
    frame(state,now) {
      viewer.resolutionScale=scenePixelRatio(devicePixelRatio,rendering.reducedResolution)/devicePixelRatio;
      viewer.resize();
      const [east,height,negativeNorth]=state.eye,north=-negativeNorth;
      const [lon,lat]=swissToWgs(east*1000,north*1000);
      const ahead=swissToWgs(east*1000+Math.sin(state.yaw)*100,north*1000+Math.cos(state.yaw)*100);
      const heading=Math.atan2((ahead[0]-lon)*Math.cos(lat*Math.PI/180),ahead[1]-lat);
      viewer.camera.setView({destination:C.Cartesian3.fromDegrees(lon,lat,height*1000),orientation:{heading,pitch:state.pitch,roll:state.roll}});
      const aspect=viewer.canvas.clientWidth/Math.max(1,viewer.canvas.clientHeight);
      viewer.scene.skyBox?.setView(state,aspect);
      viewer.camera.frustum.fov=aspect>1?2*Math.atan(Math.tan(Math.PI/6)*aspect):Math.PI/3;
      viewer.camera.frustum.near=state.near??30;viewer.camera.frustum.far=100000;
      groundSampler.update(now);
      if(detail)try{
        detailTerrain?.frame(now);if(detailSurface)detail.frame(now);
        viewDetail?.setRadius(flightControlled||state.walking?flightRadius:0);
        viewDetail?.setEnabled(!flightControlled||!detailSurface);viewDetail?.frame(now,state.walking,treeRadius);
        const showView=(!flightControlled||!detailSurface)&&Boolean(viewDetail?.ready);
        if(showView!==viewShown){viewShown=showView;detail.setVisible(!showView);viewDetail?.setVisible(showView);}
      }catch(e){detailError=e.message;detail.dispose();detail=undefined;viewDetail?.dispose();viewDetail=undefined;viewShown=false;detailTerrain?.dispose();detailTerrain=undefined;}
      const osmStatus=osm.frame(state,terrainRevision);
      if(state.walking&&detailEnabled)walkLabels??=createWalkLabels(C,viewer.scene);
      else if(walkLabels){walkLabels.dispose();walkLabels=undefined;}
      viewer.render();
      if(labelVisibility.terrainChanged())terrainRevision++;
      const gl=viewer.canvas.getContext('webgl2');
      // getError can wait for all pending GPU uploads. Poll again after flight.
      if(gl&&!flightControlled&&now-lastGlCheck>1000){glError=gl.getError();lastGlCheck=now;}
      return {renderer:'cesium',osm:osmStatus,tiles:undefined,triangles:undefined,loading,error:renderError||[...errors.values()].join('; '),glError,
        description:`Cesium · ${groundOnly()?'ground only':'roofs and canopies'}${detailEnabled?flightControlled?' · near detail':' · view-based scenery':''} · ${loading?'loading':'ready'}`,providerErrors,surface:surfaceProvider?{...surfaceProvider.stats}:undefined,
        nearDetail:((!flightControlled||!detailSurface)&&viewDetail?viewDetail.status:detail?.status)??{enabled:detailEnabled,active:false,error:detailError},ambientOcclusion:occlusion?.status,materialDetail,effectiveFlattened:groundOnly(),detailSurface};
    },
    diagnostics() {
      const gl=viewer.canvas.getContext('webgl2'),ext=gl?.getExtension('WEBGL_debug_renderer_info');
      return {gpu:ext?gl.getParameter(ext.UNMASKED_RENDERER_WEBGL):gl?.getParameter(gl.RENDERER),width:viewer.canvas.width,height:viewer.canvas.height,
        msaaSamples:viewer.scene.msaaSamples,
        camera:Object.fromEntries(['position','direction','up'].map(key=>{const p=viewer.camera[`${key}WC`];return [key,[p.x,p.y,p.z]];})),
        version:C.VERSION,terrain:groundOnly()?'swissALTI3D ground':'swissSURFACE3D roofs and canopies',imagery:'SWISSIMAGE',fovDegrees:60,nearDetail:(!flightControlled||!detailSurface)&&viewDetail?viewDetail.status:detail?.status};
    },
    dispose(){disposed=true;detailGeneration++;walkLabels?.dispose();labelVisibility?.dispose();houseNumbers?.dispose();osm?.dispose();detail?.dispose();viewDetail?.dispose();detailTerrain?.dispose();groundSampler?.dispose();surfaceProvider?.dispose();viewer?.destroy();canvas.hidden=false;host.hidden=true;},
  };
}
