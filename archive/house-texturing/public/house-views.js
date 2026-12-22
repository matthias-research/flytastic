import {houseColorUniforms,houseColorFragment,faceColorTexture} from './house-colors.js';
import {loadHouseModel} from './house-geometry.js';
import {projectHouse,facingFaces,drawSilhouette,visibleProjectedEdges,drawVisibleEdges} from './house-projection.js';
import {configureAmbientOcclusion} from '../../../public/ambient-occlusion.js';
import {buildingNoiseTexture,BUILDING_FINISH_GLSL,BUILDING_LIGHTING_GLSL} from '../../../public/building-appearance.js';

// The editor owns one viewer containing only the selected building.
export function createHouseViews(C,landscape) {
  C.Ion.defaultAccessToken='';
  const $=id=>document.getElementById(id),removers=[];
  const occlusion=configureAmbientOcclusion(C,landscape,{enabled:new URLSearchParams(location.search).get('ao')!=='0'});
  let house,frame,sphere,initial,model,modelVersion=0,disposed=false,error='',lastPose=[],buildingId;
  let projection,onProjection,selectedFaces=[],textureRevision=0,colors={};
  const faceIndices=new WeakMap();
  const selectionTexture=ids=>{
    const pixels=new Uint8Array(1024*64*4);
    if(house){
      let indices=faceIndices.get(house);
      if(!indices){indices=new Map(house.faces.map((f,i)=>[f.id,i]));faceIndices.set(house,indices);}
      for(const id of ids){const index=indices.get(id);if(index!==undefined)pixels[index*4]=255;}
    }
    return new C.TextureUniform({typedArray:pixels,width:1024,height:64,repeat:false,minificationFilter:C.TextureMinificationFilter.NEAREST,magnificationFilter:C.TextureMagnificationFilter.NEAREST});
  };
  const overlay=document.createElement('canvas');overlay.id='house-silhouette';document.querySelector('.building').append(overlay);
  const selectionShader=new C.CustomShader({
    lightingModel:C.LightingModel.UNLIT,
    uniforms:{...houseColorUniforms(C),u_buildingNoise:{type:C.UniformType.SAMPLER_2D,value:buildingNoiseTexture(C)},u_selectedFaces:{type:C.UniformType.SAMPLER_2D,value:selectionTexture([])}},
    fragmentShaderText:`${BUILDING_LIGHTING_GLSL}${BUILDING_FINISH_GLSL}
    void fragmentMain(FragmentInput fsInput, inout czm_modelMaterial material) {
      float untextured=1.0-material.alpha*u_photoTexture;
      ${houseColorFragment}
      vec3 world=(czm_inverseView*vec4(fsInput.attributes.positionEC,1.0)).xyz;
      vec3 up=normalize(world),east=normalize(cross(vec3(0,0,1),up)),north=cross(up,east);
      vec3 normal=normalize(mat3(czm_inverseView)*fsInput.attributes.normalEC);
      vec3 local=vec3(dot(normal,east),dot(normal,north),dot(normal,up));
      float finish=1.0;
      if(untextured>0.001){
        vec3 offset=mat3(czm_model)*fsInput.attributes.positionMC;
        vec3 p=vec3(dot(offset,east),dot(offset,north),dot(offset,up));
        finish=abs(local.z)<0.3?facadeFinish(p,local,length(fsInput.attributes.positionEC)):roofFinish(p.xy,length(fsInput.attributes.positionEC));
      }
      material.diffuse*=buildingLight(local,1.0,1.0)*mix(1.0,finish,untextured);
      float faceId = floor(fsInput.attributes.preview_face + 0.5);
      if (texture(u_selectedFaces, vec2((mod(faceId, 1024.0) + 0.5) / 1024.0, (floor(faceId / 1024.0) + 0.5) / 64.0)).r > 0.5)
        material.diffuse = mix(material.diffuse, czm_srgbToLinear(vec3(1.0,0.42,0.06)), 0.18);
    }`,
  });
  landscape.scene.backgroundColor=C.Color.fromCssColorString('#223b44');
  landscape.scene.globe.show=false;
  landscape.imageryLayers.removeAll();
  if(landscape.scene.sun)landscape.scene.sun.show=false;
  if(landscape.scene.moon)landscape.scene.moon.show=false;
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
  return {
    landscape,
    start(next,source,id,launchView) {
      house=next;buildingId=id;
      try{initial=launchView||JSON.parse(sessionStorage.getItem(`house-view:${id}`));}catch{initial=launchView;}
      const points=house.mesh.flatMap(t=>t.points.map(p=>new C.Cartesian3(...p.map((v,i)=>v+house.origin[i]))));
      sphere=C.BoundingSphere.fromPoints(points);frame=C.Transforms.eastNorthUpToFixedFrame(sphere.center);reset();
      $('landscape-status').textContent='Selected building';
    },
    outline(geometry=house) {house=geometry;updateProjection();},
    set onProjection(callback){onProjection=callback;},
    get projection(){return projection;},
    selectFaces(ids){selectedFaces=ids;selectionShader.setUniform('u_selectedFaces',selectionTexture(ids));updateProjection(false);landscape.scene.requestRender();},
    setColors(next){
      colors={...next};
      selectionShader.setUniform('u_faceColors',faceColorTexture(C,house,colors));
      landscape.scene.requestRender();
    },
    async preview(next,image) {
      selectionShader.setUniform('u_photoTexture',image?1:0);
      selectionShader.setUniform('u_faceColors',faceColorTexture(C,next,colors));
      const version=++modelVersion,nextModel=await loadHouseModel(C,landscape,next,image,{previewFaceIds:true,colors,customShader:selectionShader});
      if(disposed||version!==modelVersion){if(!landscape.isDestroyed())landscape.scene.primitives.remove(nextModel);return;}
      if(model)landscape.scene.primitives.remove(model);model=nextModel;textureRevision++;
    },
    reset,
    get state(){return {error,ambientOcclusion:occlusion.status,modelReady:Boolean(model?.ready),textureRevision,selectedFace:selectedFaces.at(-1),selectedFaces:[...selectedFaces],projectedFaces:projection?facingFaces(house,projection).map(f=>f.id):[]};},
    dispose(){disposed=true;modelVersion++;for(const remove of removers)remove();if(model)landscape.scene.primitives.remove(model);selectionShader.destroy();},
  };
}
