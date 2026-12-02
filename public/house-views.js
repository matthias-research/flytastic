import {loadHouseModel} from './house-geometry.js';
import {projectHouse,facingFaces,drawSilhouette,visibleProjectedEdges,drawVisibleEdges} from './house-projection.js';
import {TERRAIN_URL} from './models.js';
import {withTerrainNormals} from './terrain-normals.js';
import {createNearDetail} from './near-detail.js';

// The editor owns one viewer: a house in its actual surroundings.
export function createHouseViews(C,landscape) {
  C.Ion.defaultAccessToken='';
  const $=id=>document.getElementById(id),removers=[];
  let house,frame,sphere,initial,detail,model,modelVersion=0,disposed=false,started=false,error='',lastPose=[],buildingId;
  let projection,onProjection,selectedFaces=[],textureRevision=0;
  const selectionTexture=ids=>{
    const pixels=new Uint8Array(1024*64*4);
    for(const id of ids){const index=house.faces.findIndex(f=>f.id===id);if(index>=0)pixels[index*4]=255;}
    return new C.TextureUniform({typedArray:pixels,width:1024,height:64,repeat:false,minificationFilter:C.TextureMinificationFilter.NEAREST,magnificationFilter:C.TextureMagnificationFilter.NEAREST});
  };
  const overlay=document.createElement('canvas');overlay.id='house-silhouette';document.querySelector('.building').append(overlay);
  const selectionShader=new C.CustomShader({
    lightingModel:C.LightingModel.UNLIT,
    uniforms:{u_selectedFaces:{type:C.UniformType.SAMPLER_2D,value:selectionTexture([])}},
    fragmentShaderText:`void fragmentMain(FragmentInput fsInput, inout czm_modelMaterial material) {
      float faceId = floor(fsInput.attributes.preview_face + 0.5);
      if (texture(u_selectedFaces, vec2((mod(faceId, 1024.0) + 0.5) / 1024.0, (floor(faceId / 1024.0) + 0.5) / 64.0)).r > 0.5)
        material.diffuse = mix(material.diffuse, czm_srgbToLinear(vec3(1.0,0.42,0.06)), 0.18);
    }`,
  });
  landscape.scene.backgroundColor=C.Color.fromCssColorString('#223b44');
  landscape.scene.globe.baseColor=C.Color.fromCssColorString('#4a6266');
  landscape.scene.globe.depthTestAgainstTerrain=true;
  landscape.scene.globe.maximumScreenSpaceError=2;
  landscape.scene.globe.tileCacheSize=128;
  landscape.scene.screenSpaceCameraController.minimumZoomDistance=1;
  landscape.scene.screenSpaceCameraController.enableCollisionDetection=false;
  try {
    const saved=sessionStorage.getItem('flytastic:return');
    if(saved&&saved.startsWith('/?'))$('back-to-flytastic').href=saved;
  }catch{}
  removers.push(landscape.scene.renderError.addEventListener((scene,e)=>{error=e.message;}));
  removers.push(landscape.scene.preRender.addEventListener(()=>{
    landscape.camera.frustum.near=.1;
    if(!house)return;
    const xyz=p=>[p.x,p.y,p.z],camera=landscape.camera;
    const value=JSON.stringify({position:xyz(camera.positionWC),direction:xyz(camera.directionWC),up:xyz(camera.upWC)});
    const width=landscape.canvas.clientWidth,height=landscape.canvas.clientHeight;
    const pose=[...xyz(camera.positionWC),...xyz(camera.directionWC),...xyz(camera.upWC),width,height];
    const cameraChanged=pose.slice(0,9).some((v,i)=>Math.abs(v-(lastPose[i]??Infinity))>(i<3?1e-7:1e-10));
    if(cameraChanged||pose[9]!==lastPose[9]||pose[10]!==lastPose[10]){lastPose=pose;updateProjection();try{sessionStorage.setItem(`house-view:${buildingId}`,value);}catch{}}
  }));
  function updateProjection(reproject=true) {
    if(!house)return;
    const camera=landscape.camera,xyz=p=>[p.x,p.y,p.z];
    if(reproject||!projection)projection=projectHouse(house,{position:xyz(camera.positionWC).map((v,i)=>v-house.origin[i]),direction:xyz(camera.directionWC),up:xyz(camera.upWC)});
    overlay.width=Math.round(landscape.canvas.clientWidth*devicePixelRatio);overlay.height=Math.round(landscape.canvas.clientHeight*devicePixelRatio);
    const ctx=overlay.getContext('2d');
    if(projection) {
      const [x,y,w,h]=projection.bounds,frustum=camera.frustum;
      const sy=overlay.height/(2*Math.tan(frustum.fovy/2));
      const cssScale=landscape.canvas.clientHeight/(2*Math.tan(frustum.fovy/2));
      projection.screenSize=[w*cssScale,h*cssScale];
      projection.screenFrame=[x*cssScale+landscape.canvas.clientWidth/2,y*cssScale+landscape.canvas.clientHeight/2,w*cssScale,h*cssScale];
      const transform=p=>[(x+p[0]*w)*sy+overlay.width/2,(y+p[1]*h)*sy+overlay.height/2];
      drawVisibleEdges(ctx,visibleProjectedEdges(house,projection),transform,1.5*devicePixelRatio);
      drawSilhouette(ctx,projection.triangles,transform,2*devicePixelRatio);
      for(const id of selectedFaces)drawVisibleEdges(ctx,visibleProjectedEdges(house,projection,512,id),transform,2.5*devicePixelRatio,'#ff8a1c');
      $('selected-face').textContent=selectedFaces.length?`${selectedFaces.length} Flächen · Umschalt + Ziehen malt`:'Eine Fläche antippen';
    } else $('selected-face').textContent='Für die Ausrichtung vom Haus wegzoomen';
    onProjection?.(projection);
  }
  function reset() {
    if(!frame)return;
    let heading=.5,pitch=-.28;
    if(initial?.position?.length===3&&initial.position.every(Number.isFinite)) {
      const local=C.Matrix4.multiplyByPoint(C.Matrix4.inverseTransformation(frame,new C.Matrix4()),new C.Cartesian3(...initial.position),new C.Cartesian3());
      if(C.Cartesian3.magnitude(local)>1){heading=Math.atan2(-local.x,-local.y);pitch=-Math.atan2(local.z,Math.hypot(local.x,local.y));}
    }
    landscape.camera.lookAtTransform(frame);
    landscape.camera.lookAt(sphere.center,new C.HeadingPitchRange(heading,pitch,Math.max(15,sphere.radius*3.5)));
  }
  const divider=$('view-divider'),stack=document.querySelector('main');let ratio=.5;
  function resize(value) {
    ratio=Math.max(.25,Math.min(.75,value));stack.style.setProperty('--split',`${ratio*100}%`);
    divider.setAttribute('aria-valuenow',Math.round(ratio*100));landscape.resize();
  }
  divider.onpointerdown=e=>{e.preventDefault();divider.setPointerCapture(e.pointerId);};
  divider.onpointermove=e=>{
    if(!divider.hasPointerCapture(e.pointerId))return;
    const r=stack.getBoundingClientRect();
    resize(matchMedia('(orientation: portrait)').matches?(e.clientY-r.top)/r.height:(e.clientX-r.left)/r.width);
  };
  divider.onpointerup=divider.onpointercancel=e=>{if(divider.hasPointerCapture(e.pointerId))divider.releasePointerCapture(e.pointerId);};
  divider.onkeydown=e=>{
    if(!['ArrowUp','ArrowDown','ArrowLeft','ArrowRight','Home'].includes(e.key))return;
    e.preventDefault();resize(e.key==='Home'?.5:ratio+(['ArrowUp','ArrowLeft'].includes(e.key)?-.05:.05));
  };
  const orientation=matchMedia('(orientation: portrait)');
  const updateOrientation=()=>divider.setAttribute('aria-orientation',orientation.matches?'horizontal':'vertical');
  orientation.addEventListener('change',updateOrientation);updateOrientation();
  removers.push(()=>orientation.removeEventListener('change',updateOrientation));
  async function surroundings(source) {
    if(source.tile.url.endsWith('/demo.b3dm')){landscape.scene.globe.show=false;$('landscape-status').textContent='Demohaus';return;}
    $('landscape-status').textContent='Landschaft wird geladen …';
    landscape.imageryLayers.addImageryProvider(new C.UrlTemplateImageryProvider({url:'https://wmts.geo.admin.ch/1.0.0/ch.swisstopo.swissimage/default/current/3857/{z}/{x}/{y}.jpeg',
      tilingScheme:new C.WebMercatorTilingScheme(),maximumLevel:16,rectangle:C.Rectangle.fromDegrees(5.140242,45.398181,11.47757,48.230651),credit:'© swisstopo'}));
    try {
      const terrain=withTerrainNormals(C,await C.CesiumTerrainProvider.fromUrl(TERRAIN_URL,{credit:'© swisstopo',requestVertexNormals:true}));
      if(disposed)return;landscape.terrainProvider=terrain;
      detail=createNearDetail(C,landscape,{excludeHouse:source});
      removers.push(landscape.scene.preUpdate.addEventListener(()=>{
        if(!detail)return;
        try {
          detail.frame(performance.now());const state=detail.status;
          $('landscape-status').textContent=state.error?'Einige Gebäude nicht verfügbar':state.readyTiles?'© swisstopo':state.active?'Gebäude werden geladen …':'© swisstopo';
        }catch{detail.dispose();detail=undefined;$('landscape-status').textContent='Umgebung nicht verfügbar';}
      }));
    }catch{if(!disposed)$('landscape-status').textContent='Umgebung nicht verfügbar · Haus bleibt bearbeitbar';}
  }
  return {
    landscape,
    start(next,source,id,launchView) {
      house=next;buildingId=id;
      try{initial=launchView||JSON.parse(sessionStorage.getItem(`house-view:${id}`));}catch{initial=launchView;}
      const points=house.mesh.flatMap(t=>t.points.map(p=>new C.Cartesian3(...p.map((v,i)=>v+house.origin[i]))));
      sphere=C.BoundingSphere.fromPoints(points);frame=C.Transforms.eastNorthUpToFixedFrame(sphere.center);reset();
      if(!started){started=true;surroundings(source);}
    },
    outline(geometry=house) {house=geometry;updateProjection();},
    set onProjection(callback){onProjection=callback;},
    get projection(){return projection;},
    selectFaces(ids){selectedFaces=ids;selectionShader.setUniform('u_selectedFaces',selectionTexture(ids));updateProjection(false);landscape.scene.requestRender();},
    async preview(next,image) {
      const version=++modelVersion,nextModel=await loadHouseModel(C,landscape,next,image,{previewFaceIds:true,customShader:selectionShader});
      if(disposed||version!==modelVersion){if(!landscape.isDestroyed())landscape.scene.primitives.remove(nextModel);return;}
      if(model)landscape.scene.primitives.remove(model);model=nextModel;textureRevision++;
    },
    reset,
    get state(){return {detail:detail?.status,error,modelReady:Boolean(model?.ready),textureRevision,selectedFace:selectedFaces.at(-1),selectedFaces:[...selectedFaces],projectedFaces:projection?facingFaces(house,projection).map(f=>f.id):[]};},
    dispose(){disposed=true;modelVersion++;for(const remove of removers)remove();detail?.dispose();if(model)landscape.scene.primitives.remove(model);selectionShader.destroy();},
  };
}
