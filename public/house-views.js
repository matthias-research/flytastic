import {loadHouseModel,faceBoundaryEdges,frameCorners,faceToAtlas,homography} from './house-geometry.js';
import {TERRAIN_URL} from './models.js';
import {withTerrainNormals} from './terrain-normals.js';
import {createNearDetail} from './near-detail.js';

// The editor owns one viewer: a house in its actual surroundings.
export function createHouseViews(C,landscape) {
  C.Ion.defaultAccessToken='';
  const $=id=>document.getElementById(id),removers=[];
  let house,frame,sphere,initial,detail,model,modelVersion=0,disposed=false,started=false,error='',lastPose='',buildingId;
  let photoSource,liveRevision=0;
  // Handles change only these uniforms. The saved atlas and model stay intact.
  const liveShader=new C.CustomShader({
    lightingModel:C.LightingModel.UNLIT,
    uniforms:{
      u_previewFace:{type:C.UniformType.FLOAT,value:-1},
      u_photoTransform:{type:C.UniformType.MAT3,value:C.Matrix3.clone(C.Matrix3.IDENTITY)},
      u_photoSize:{type:C.UniformType.VEC2,value:new C.Cartesian2(1,1)},
      u_faceColor:{type:C.UniformType.VEC3,value:new C.Cartesian3(.65,.63,.58)},
      u_photo:{type:C.UniformType.SAMPLER_2D,value:new C.TextureUniform({typedArray:new Uint8Array([0,0,0,0]),width:1,height:1,repeat:false})},
    },
    fragmentShaderText:`void fragmentMain(FragmentInput fsInput, inout czm_modelMaterial material) {
      if (abs(fsInput.attributes.preview_face - u_previewFace) > 0.1) return;
      vec3 projected = u_photoTransform * vec3(fsInput.attributes.texCoord_0, 1.0);
      vec2 uv = projected.xy / projected.z / u_photoSize;
      vec4 photo = vec4(0.0);
      if (all(greaterThanEqual(uv, vec2(0.0))) && all(lessThan(uv, vec2(1.0)))) photo = texture(u_photo, uv);
      material.diffuse = czm_srgbToLinear(mix(u_faceColor, photo.rgb, photo.a));
      material.alpha = 1.0;
    }`,
  });
  function clearLivePreview() {if(disposed)return;liveShader.setUniform('u_previewFace',-1);landscape.scene.requestRender();}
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
    if(value!==lastPose){lastPose=value;try{sessionStorage.setItem(`house-view:${buildingId}`,value);}catch{}}
  }));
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
    outline(face,geometry=house) {
      landscape.entities.removeAll();
      for(const edge of faceBoundaryEdges(geometry,face))landscape.entities.add({polyline:{positions:edge.world.map(p=>new C.Cartesian3(...p.map((v,i)=>v+geometry.origin[i]))),width:6,
        material:new C.PolylineOutlineMaterialProperty({color:C.Color.YELLOW,outlineColor:C.Color.BLACK.withAlpha(.98),outlineWidth:2}),arcType:C.ArcType.NONE}});
      $('selected-face').textContent=`Fläche ${face.id}`;
    },
    async preview(next,image) {
      clearLivePreview();
      const version=++modelVersion,nextModel=await loadHouseModel(C,landscape,next,image,{previewFaceIds:true,customShader:liveShader});
      if(disposed||version!==modelVersion){if(!landscape.isDestroyed())landscape.scene.primitives.remove(nextModel);return;}
      if(model)landscape.scene.primitives.remove(model);model=nextModel;
    },
    livePreview(geometry,face,image,handles,source) {
      if(!image||!handles){clearLivePreview();return;}
      const h=homography(frameCorners(face).map(p=>faceToAtlas(face,p).map(v=>v/geometry.size)),handles);
      if(photoSource!==source) {
        const input=document.createElement('canvas');input.width=image.width;input.height=image.height;
        const ctx=input.getContext('2d',{willReadFrequently:true});ctx.drawImage(image,0,0);
        // Keep the photo's top row at v=0, matching the editor's atlas coordinates.
        liveShader.setUniform('u_photo',new C.TextureUniform({typedArray:ctx.getImageData(0,0,image.width,image.height).data,width:image.width,height:image.height,repeat:false}));
        photoSource=source;
      }
      liveShader.setUniform('u_photoTransform',C.Matrix3.fromRowMajorArray([...h,1]));
      liveShader.setUniform('u_photoSize',new C.Cartesian2(image.width,image.height));
      liveShader.setUniform('u_faceColor',new C.Cartesian3(...(face.color||[.65,.63,.58])));
      liveShader.setUniform('u_previewFace',geometry.faces.indexOf(face));liveRevision++;
      landscape.scene.requestRender();
    },
    clearLivePreview,
    reset,
    get state(){return {detail:detail?.status,error,modelReady:Boolean(model?.ready),liveRevision,liveFace:liveShader.uniforms.u_previewFace.value};},
    dispose(){disposed=true;modelVersion++;for(const remove of removers)remove();detail?.dispose();if(model)landscape.scene.primitives.remove(model);liveShader.destroy();},
  };
}
