import {prepareHouse,loadHouseModel} from './house-model.js';
import {extractBuilding,demoTriangles} from './house-building.js';
import {facadeStyle,customWallGrid,facadeUniform,CHURCH_WINDOW_HEIGHT} from './building-appearance.js';
import {appearanceKey,appearanceUniforms} from './house-appearance.js';
import {createSceneryShader} from './near-detail.js';
import {configureAmbientOcclusion} from './ambient-occlusion.js';

const $=id=>document.getElementById(id),C=window.Cesium,api='/api/house-appearance';
let source,id,house,record,user,model,shader,sphere,initialView,style,baseline=0,busy=true,appearance={},saved={},error='',disposed=false;
const abort=new AbortController();
let returnUrl='/?model=swisstopo&detail=1',leaving=false;
const ordered=value=>JSON.stringify(Object.entries(value).sort(([a],[b])=>a.localeCompare(b)));
const dirty=()=>ordered(appearance)!==ordered(saved);
const message=(text,failed=false)=>{$('status').textContent=text;$('status').dataset.error=String(failed);};
async function request(route='',data){
  const response=await fetch(api+route,{signal:abort.signal,...(data===undefined?{}:{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(data)})});
  const result=await response.json();if(!response.ok)throw Error(result.error||'Anfrage fehlgeschlagen.');return result;
}
const guard=fn=>async(...args)=>{if(busy)return;busy=true;controls();try{await fn(...args);}catch(e){message(e.message,true);}finally{busy=false;controls();}};
function controls(){
  const readonly=record?.slot==='rendered';
  $('parameters').disabled=busy||leaving||!house||readonly;
  $('save').disabled=busy||leaving||!house;
  $('back-to-flytastic').disabled=busy||leaving;
  $('owner-access').hidden=Boolean(user);$('owner-review').hidden=!user;
  for(const key of ['publish','discard'])$(key).disabled=busy||!record||!record.pendingReview||readonly;
  $('publish').disabled||=dirty();
  $('inspect-approved').disabled=busy||!record?.finalized;$('inspect-draft').disabled=busy||!record;
  $('reload').disabled=busy||!id;$('reviews-load').disabled=busy;
  $('revision').textContent=record?`${readonly?'Freigegeben':'Entwurf'} ${record.revision} · ${record.pendingReview?'wartet auf Prüfung':'freigegeben'}`:'Noch nicht gespeichert';
  const noWindows=appearance.windows===false;
  for(const key of ['window-spacing','window-width','window-height','shutters'])$(key).disabled=noWindows;
  $('shutter-color').disabled=noWindows||appearance.shutters!==true;
}
function sync(){
  const hex=rgb=>'#'+Array.from(rgb,v=>Math.round(v).toString(16).padStart(2,'0')).join('');
  const roof=house?.mesh.find(t=>t.roofColor)?.roofColor;
  const defaults=style||facadeStyle(source?.buildingId,source?`${source.tile.url}:${source.part}:${source.feature}`:'');
  $('roof-color').value=appearance.roofColor||(roof?hex(roof):'#827468');$('wall-color').value=appearance.wallColor||hex(defaults.slice(0,3));
  const generatedRatio=Math.min(1.2*(0.196+0.052*((defaults[3]/255*7)%1))*(appearance.windowWidth??1),0.40)*2;
  const widthPercent=Math.round((appearance.windowWidthRatio??generatedRatio)*100);
  $('window-width').value=widthPercent;$('window-width-value').textContent=`${appearance.windowWidthRatio===undefined&&appearance.windowWidth===undefined?'Automatisch · ':''}${widthPercent} % des Abstands`;
  $('window-spacing').value=appearance.windowSpacing===0?20:appearance.windowSpacing??(2.45+(defaults[3]%5)*0.14);
  $('window-spacing-value').textContent=appearance.windowSpacing===undefined?'Automatisch':appearance.windowSpacing===0?'Ein Fenster pro Wand':`${appearance.windowSpacing.toLocaleString('de-CH')} m`;
  $('window-spacing').setAttribute('aria-valuetext',$('window-spacing-value').textContent);
  const church=house?.mesh.some(t=>t.churchType==='church');
  const defaultHeight=church?CHURCH_WINDOW_HEIGHT:(0.226+0.045*((defaults[3]/255*13)%1))*2;
  const heightPercent=Math.round((appearance.windowHeightRatio??defaultHeight)*100);
  $('window-height').value=heightPercent;$('window-height-value').textContent=`${appearance.windowHeightRatio===undefined?'Automatisch · ':''}${heightPercent} % der ${church?'Wandhöhe':'Stockwerkshöhe'}`;
  $('windows').checked=appearance.windows!==false;$('shutters').checked=appearance.shutters===true;$('shutter-color').value=appearance.shutterColor||'#48654d';
  if(shader)for(const [key,value] of Object.entries(appearanceUniforms(C,appearance)))shader.setUniform(key,value.value);
  viewer.scene.requestRender();controls();
}
function updateGrid(){
  if(!house)return;
  house.facade=customWallGrid(house,style||facadeStyle(source.buildingId,`${source.tile.url}:${source.part}:${source.feature}`),appearance);
  shader?.setUniform('u_facadeMap',facadeUniform(C,house.facade));
}
function change(key,value){
  if(busy||!house||record?.slot==='rendered')return;
  if(key==='windowWidthRatio')delete appearance.windowWidth;
  if(value===undefined)delete appearance[key];else appearance[key]=value;
  if(key==='windowSpacing')updateGrid();sync();message('Vorschau · Noch nicht gespeichert.');
}
for(const [element,key] of [['roof-color','roofColor'],['wall-color','wallColor'],['shutter-color','shutterColor']])$(element).oninput=e=>change(key,e.target.value);
const canPickColor=typeof window.EyeDropper==='function';
$('eyedropper-help').hidden=canPickColor;
for(const [surface,key] of [['roof','roofColor'],['wall','wallColor']]){
  const button=$(surface+'-eyedropper');
  button.disabled=!canPickColor;
  button.onclick=async()=>{
    if(button.matches(':disabled'))return;
    try{
      // Open directly from the click to retain browser user activation.
      const {sRGBHex}=await new window.EyeDropper().open({signal:abort.signal});
      if(!disposed)change(key,sRGBHex.toLowerCase());
    }catch(e){
      if(e.name!=='AbortError'&&!disposed)message('Die Pipette konnte nicht geöffnet werden. Bitte das Farbfeld verwenden.',true);
    }
  };
}
$('window-width').oninput=e=>change('windowWidthRatio',Number(e.target.value)/100);
$('window-spacing').oninput=e=>change('windowSpacing',Number(e.target.value)===20?0:Number(e.target.value));
$('window-height').oninput=e=>change('windowHeightRatio',Number(e.target.value)/100);
$('windows').onchange=e=>change('windows',e.target.checked);
$('shutters').onchange=e=>change('shutters',e.target.checked);
$('reset-all').onclick=()=>{if(busy||record?.slot==='rendered')return;appearance={};updateGrid();sync();message('Automatische Darstellung · Noch nicht gespeichert.');};

C.Ion.defaultAccessToken='';
const viewer=new C.Viewer('building-view',{baseLayer:false,baseLayerPicker:false,geocoder:false,homeButton:false,sceneModePicker:false,navigationHelpButton:false,animation:false,timeline:false,fullscreenButton:false,infoBox:false,selectionIndicator:false,skyBox:false,skyAtmosphere:false});
viewer.scene.backgroundColor=C.Color.fromCssColorString('#223b44');viewer.scene.globe.show=false;
viewer.scene.screenSpaceCameraController.minimumZoomDistance=1;viewer.scene.screenSpaceCameraController.enableCollisionDetection=false;
const cameraControls=viewer.scene.screenSpaceCameraController;
cameraControls.enableTranslate=false;cameraControls.enableLook=false;cameraControls.enableTilt=false;
cameraControls.rotateEventTypes=[C.CameraEventType.LEFT_DRAG,C.CameraEventType.MIDDLE_DRAG,
  {eventType:C.CameraEventType.LEFT_DRAG,modifier:C.KeyboardEventModifier.SHIFT},
  {eventType:C.CameraEventType.LEFT_DRAG,modifier:C.KeyboardEventModifier.CTRL}];
viewer.camera.constrainedAxis=C.Cartesian3.UNIT_Z;
viewer.scene.preRender.addEventListener(()=>{viewer.camera.frustum.near=.1;});
viewer.scene.renderError.addEventListener((scene,e)=>{error=e.message;message('3D-Vorschau: '+error,true);});
configureAmbientOcclusion(C,viewer,{enabled:new URLSearchParams(location.search).get('ao')!=='0'});
function resetView(){
  if(!sphere)return;const frame=C.Transforms.eastNorthUpToFixedFrame(sphere.center);let heading=.5,pitch=-.28;
  if(initialView?.position?.length===3&&initialView.position.every(Number.isFinite)){
    const local=C.Matrix4.multiplyByPoint(C.Matrix4.inverseTransformation(frame,new C.Matrix4()),new C.Cartesian3(...initialView.position),new C.Cartesian3());
    heading=Math.atan2(-local.x,-local.y);pitch=-Math.atan2(local.z,Math.hypot(local.x,local.y));
  }
  viewer.camera.lookAt(sphere.center,new C.HeadingPitchRange(heading,pitch,Math.max(15,sphere.radius*3.5)));
  // Retain the house-centered frame so dragging and zooming share its pivot.
}
$('reset-view').onclick=resetView;
async function preview(){
  if(!house)return;
  // Use the flight renderer's wall classification and procedural shader.
  house.facade=customWallGrid(house,style||facadeStyle(source.buildingId,`${source.tile.url}:${source.part}:${source.feature}`),appearance);
  const nextShader=createSceneryShader(C,'customHouse',{walls:'#e9e7e2',lights:1,ambient:1},undefined,{house,appearance},true,true);
  nextShader.setUniform('u_ready',1);nextShader.setUniform('u_age',1);nextShader.setUniform('u_layerOpacity',1);
  let next;try{next=await loadHouseModel(C,viewer,house,{customShader:nextShader});}catch(e){nextShader.destroy();throw e;}
  if(disposed){viewer.scene.primitives.remove(next);nextShader.destroy();return;}
  if(model)viewer.scene.primitives.remove(model);if(shader&&!shader.isDestroyed())shader.destroy();model=next;shader=nextShader;
}
async function loadRecord(slot='draft'){
  record=await request(`/${id}?slot=${slot}`);baseline=record?.latest||(await request(`/${id}?baseline=1`))?.latest||0;
  appearance={...record?.appearance};saved={...appearance};await preview();sync();
}
function returnToViewer(){
  leaving=true;
  controls();
  location.replace(returnUrl);
}
$('save').onclick=guard(async()=>{
  if(dirty()&&record?.slot!=='rendered'){
    message('Änderungen werden gespeichert …');
    record=await request(`/${id}/save`,{source,appearance,baseRevision:record?.latest||baseline});
    saved={...appearance};
  }
  returnToViewer();
});
$('back-to-flytastic').onclick=()=>{
  appearance={...saved};
  returnToViewer();
};
async function reviews(){
  if(!user)return;const pending=await request('/reviews');$('reviews').replaceChildren();
  for(const item of pending){const li=document.createElement('li'),link=document.createElement('a');link.href=`/house-editor.html?id=${item.id}&review=1`;link.textContent=`Entwurf ${item.latest} · ${new Date(item.date).toLocaleString('de-CH')}`;li.append(link);$('reviews').append(li);}
}
$('owner-access').onsubmit=async e=>{e.preventDefault();await guard(async()=>{({user}=await request('/owner/login',{key:$('owner-key').value}));$('owner-key').value='';await reviews();message('Prüfung entsperrt.');})();};
$('logout').onclick=guard(async()=>{await request('/logout',{});user=null;$('reviews').replaceChildren();});
$('reviews-load').onclick=guard(reviews);
$('inspect-draft').onclick=guard(()=>loadRecord());$('reload').onclick=guard(()=>loadRecord());$('inspect-approved').onclick=guard(()=>loadRecord('rendered'));
$('publish').onclick=guard(async()=>{record=await request(`/${id}/publish`,{baseRevision:record.latest,revision:record.revision});await reviews();message('Änderungen freigegeben.');});
$('discard').onclick=guard(async()=>{
  const result=await request(`/${id}/discard`,{baseRevision:record.latest,revision:record.revision});
  if(result.removed){record=null;baseline=(await request(`/${id}?baseline=1`)).latest;appearance={};saved={};await preview();sync();}
  else await loadRecord();await reviews();message('Änderungen verworfen.');
});
window.addEventListener('beforeunload',e=>{if(dirty()){e.preventDefault();e.returnValue='';}});
window.addEventListener('pagehide',()=>{disposed=true;abort.abort();viewer.destroy();if(shader&&!shader.isDestroyed())shader.destroy();});
async function boot(){
  try{const back=sessionStorage.getItem('flytastic:return');if(back?.startsWith('/?'))returnUrl=back;}catch{}
  ({user}=await request('/session'));const query=new URLSearchParams(location.search);
  if(query.has('review'))$('review').open=true;
  if(query.has('id')){id=query.get('id');const existing=await request(`/${id}`);if(!existing)throw Error('Haus nicht gefunden.');source=existing.source;}
  else if(query.has('demo'))source={tile:{url:'https://3d.geo.admin.ch/ch.swisstopo.swissbuildings3d.3d/v1/20260520/demo.b3dm',frame:[1,0,0,0,0,1,0,0,0,0,1,0,0,0,0,1],upAxis:'Z'},part:0,feature:0};
  else if(location.hash){const {view,...selected}=JSON.parse(decodeURIComponent(location.hash.slice(1)));source=selected;initialView=view;}
  else if(query.has('review')){await reviews();message(user?'Haus aus der Prüfliste auswählen.':'Für die Prüfung entsperren.');return;}
  else throw Error('Bitte zuerst ein Haus im Flug auswählen.');
  if(source.tile.url.endsWith('/demo.b3dm'))house=prepareHouse(demoTriangles(C));
  else {const extracted=await extractBuilding(source,undefined,abort.signal,{preview:true});house=extracted.house;source=extracted.source;style=extracted.style;}
  if(!id)id=Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',new TextEncoder().encode(appearanceKey(source)))),v=>v.toString(16).padStart(2,'0')).join('');
  sphere=C.BoundingSphere.fromPoints(house.mesh.flatMap(t=>t.points.map(p=>new C.Cartesian3(...p.map((v,i)=>v+house.origin[i])))));resetView();
  await loadRecord();await reviews();message('Haus drehen und Einstellungen direkt in der Vorschau prüfen.');
}
window.houseWorkshop={get state(){return {id,house,record,appearance:{...appearance},dirty:dirty(),views:{modelReady:Boolean(model?.ready),error}};},viewer};
boot().catch(e=>message(e.message,true)).finally(()=>{busy=false;controls();});
