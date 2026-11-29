import {loadHouseModel,faceBoundaryEdges} from './house-geometry.js';
import {TERRAIN_URL} from './models.js';
import {withTerrainNormals} from './terrain-normals.js';
import {createNearDetail} from './near-detail.js';
import {cameraFromGeographic,cameraHash} from './camera-state.js';

// Both cameras orbit the same building center in the same ENU reference frame.
export function createHouseViews(C,isolated) {
  C.Ion.defaultAccessToken='';
  const landscape=new C.Viewer('landscape-view',{baseLayer:false,baseLayerPicker:false,geocoder:false,homeButton:false,sceneModePicker:false,navigationHelpButton:false,
    animation:false,timeline:false,fullscreenButton:false,infoBox:false,selectionIndicator:false,skyBox:false,skyAtmosphere:false});
  landscape.scene.backgroundColor=C.Color.fromCssColorString('#223b44');landscape.scene.globe.baseColor=C.Color.fromCssColorString('#4a6266');
  landscape.scene.globe.depthTestAgainstTerrain=true;landscape.scene.globe.maximumScreenSpaceError=2;landscape.scene.globe.tileCacheSize=128;
  const $=id=>document.getElementById(id);
  let house,buildingId,frame,sphere,initial,active=isolated,detail,model,modelVersion=0,disposed=false,started=false,ratio=.5;
  let linked=true,lastPose='',lastReturnPose='',error='';const removers=[];
  const xyz=p=>[p.x,p.y,p.z];
  function pose(viewer) {
    const camera=viewer.camera;return {position:xyz(camera.positionWC),direction:xyz(camera.directionWC),up:xyz(camera.upWC)};
  }
  function sync(from,to) {
    if(!frame)return;
    to.camera.setView({destination:C.Cartesian3.clone(from.camera.positionWC),orientation:{direction:C.Cartesian3.clone(from.camera.directionWC),up:C.Cartesian3.clone(from.camera.upWC)}});
  }
  function updateCompass(viewer,id) {
    const heading=(C.Math.toDegrees(viewer.camera.heading)%360+360)%360;
    $(id).textContent=`Bearing ${Math.round(heading).toString().padStart(3,'0')}°`;
  }
  function updateReturnLink() {
    if(!house)return;
    const signature=JSON.stringify(pose(landscape));if(signature===lastReturnPose)return;lastReturnPose=signature;
    const camera=landscape.camera,p=camera.positionCartographic;
    const state=cameraFromGeographic({longitude:C.Math.toDegrees(p.longitude),latitude:C.Math.toDegrees(p.latitude),height:p.height,
      heading:camera.heading,pitch:camera.pitch,roll:camera.roll});
    $('back-to-flytastic').href=`/?model=swisstopo&detail=1${cameraHash(state)}`;
  }
  $('back-to-flytastic').addEventListener('click',updateReturnLink);
  for(const [viewer,compass] of [[isolated,'isolated-compass'],[landscape,'landscape-compass']]) {
    removers.push(viewer.scene.renderError.addEventListener((scene,e)=>{error=e.message;}));
    viewer.scene.screenSpaceCameraController.minimumZoomDistance=1;
    viewer.scene.screenSpaceCameraController.enableCollisionDetection=false;
    const activate=()=>{active=viewer;};
    for(const event of ['pointerdown','wheel','focusin']){viewer.canvas.addEventListener(event,activate);removers.push(()=>viewer.canvas.removeEventListener(event,activate));}
    removers.push(viewer.scene.preRender.addEventListener(()=>{
      // A common vertical FOV keeps the apparent scale consistent after resizing.
      const aspect=viewer.canvas.clientWidth/Math.max(1,viewer.canvas.clientHeight);
      viewer.camera.frustum.fov=aspect>1?2*Math.atan(Math.tan(Math.PI/6)*aspect):Math.PI/3;
      viewer.camera.frustum.near=.1;
      updateCompass(viewer,compass);
      if(viewer===landscape)updateReturnLink();
      if(!house||active!==viewer)return;
      if(linked)sync(viewer,viewer===isolated?landscape:isolated);
      const value=JSON.stringify(pose(viewer));
      if(value!==lastPose){lastPose=value;try{sessionStorage.setItem(`house-view:${buildingId}`,value);}catch{}}
    }));
  }
  $('link-cameras').onchange=()=>{linked=$('link-cameras').checked;if(linked)sync(active,active===isolated?landscape:isolated);};
  $('match-views').onclick=()=>sync(active,active===isolated?landscape:isolated);
  function reset() {
    if(!frame)return;
    let heading=.5,pitch=-.28;
    if(initial?.position?.length===3&&initial.position.every(Number.isFinite)) {
      const local=C.Matrix4.multiplyByPoint(C.Matrix4.inverseTransformation(frame,new C.Matrix4()),new C.Cartesian3(...initial.position),new C.Cartesian3());
      if(C.Cartesian3.magnitude(local)>1){heading=Math.atan2(-local.x,-local.y);pitch=-Math.atan2(local.z,Math.hypot(local.x,local.y));}
    }
    isolated.camera.lookAtTransform(frame);landscape.camera.lookAtTransform(frame);
    isolated.camera.lookAt(sphere.center,new C.HeadingPitchRange(heading,pitch,Math.max(15,sphere.radius*3.5)));
    sync(isolated,landscape);active=isolated;
  }
  const divider=$('view-divider'),stack=$('view-stack');
  function resize(value) {
    ratio=Math.max(.2,Math.min(.8,value));stack.style.gridTemplateRows=`minmax(0,${ratio}fr) 10px minmax(0,${1-ratio}fr)`;
    divider.setAttribute('aria-valuenow',Math.round(ratio*100));isolated.resize();landscape.resize();
  }
  divider.onpointerdown=e=>{e.preventDefault();divider.setPointerCapture(e.pointerId);};
  divider.onpointermove=e=>{if(divider.hasPointerCapture(e.pointerId)){const r=stack.getBoundingClientRect();resize((e.clientY-r.top)/r.height);}};
  divider.onpointerup=e=>{if(divider.hasPointerCapture(e.pointerId))divider.releasePointerCapture(e.pointerId);};
  divider.onkeydown=e=>{if(['ArrowUp','ArrowDown','Home'].includes(e.key)){e.preventDefault();resize(e.key==='Home'?.5:ratio+(e.key==='ArrowUp'?-.05:.05));}};
  async function surroundings(source) {
    if(source.tile.url.endsWith('/demo.b3dm')) {
      landscape.scene.globe.show=false;$('landscape-status').textContent='Demo house · surroundings offline';return;
    }
    $('landscape-status').textContent='Loading terrain and nearby houses…';
    landscape.imageryLayers.addImageryProvider(new C.UrlTemplateImageryProvider({url:'https://wmts.geo.admin.ch/1.0.0/ch.swisstopo.swissimage/default/current/3857/{z}/{x}/{y}.jpeg',
      tilingScheme:new C.WebMercatorTilingScheme(),maximumLevel:16,rectangle:C.Rectangle.fromDegrees(5.140242,45.398181,11.47757,48.230651),credit:'© swisstopo'}));
    try {
      const terrain=withTerrainNormals(C,await C.CesiumTerrainProvider.fromUrl(TERRAIN_URL,{credit:'© swisstopo',requestVertexNormals:true}));
      if(disposed)return;landscape.terrainProvider=terrain;
      try{detail=createNearDetail(C,landscape,{excludeHouse:source});}catch(e){$('landscape-status').textContent='Terrain ready · nearby houses unavailable';return;}
      removers.push(landscape.scene.preUpdate.addEventListener(()=>{
        if(!detail)return;
        try {
          detail.frame(performance.now());const state=detail.status;
          $('landscape-status').textContent=state.error?'Terrain ready · some nearby scenery unavailable':state.readyTiles?'SWISSIMAGE · terrain · nearby houses':state.active?'Preparing nearby houses…':'SWISSIMAGE · terrain';
        }catch(e){detail.dispose();detail=undefined;$('landscape-status').textContent='Terrain ready · nearby houses unavailable';}
      }));
    }catch(e){if(!disposed)$('landscape-status').textContent='Terrain unavailable · selected house still visible';}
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
      for(const viewer of [isolated,landscape]) {
        viewer.entities.removeAll();
        for(const edge of faceBoundaryEdges(geometry,face))viewer.entities.add({polyline:{positions:edge.world.map(p=>new C.Cartesian3(...p.map((v,i)=>v+geometry.origin[i]))),width:6,
          // Use the translucent pass so hidden edges draw after the opaque house.
          material:new C.PolylineOutlineMaterialProperty({color:C.Color.YELLOW,outlineColor:C.Color.BLACK.withAlpha(.98),outlineWidth:2}),
          depthFailMaterial:viewer===isolated?new C.PolylineDashMaterialProperty({color:C.Color.YELLOW.withAlpha(.8),dashLength:16}):undefined,arcType:C.ArcType.NONE}});
      }
      document.querySelector('#building-view + .view-title').textContent=`Isolated house · ${face.id}`;
    },
    async preview(next,image) {
      const version=++modelVersion,nextModel=await loadHouseModel(C,landscape,next,image);
      if(disposed||version!==modelVersion){if(!landscape.isDestroyed())landscape.scene.primitives.remove(nextModel);return;}
      if(model)landscape.scene.primitives.remove(model);model=nextModel;
    },
    reset,
    get state(){return {linked,active:active===isolated?'isolated':'landscape',detail:detail?.status,error};},
    dispose(){disposed=true;modelVersion++;$('back-to-flytastic').removeEventListener('click',updateReturnLink);for(const remove of removers)remove();detail?.dispose();landscape.destroy();},
  };
}
