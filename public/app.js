import {configureHouseReview} from './house-review.js';
import {houseRequest} from './house-contributions.js';
import { readCamera, cameraHash, cameraInBounds } from './camera-state.js';
import { FlightController, clamp, MIN_PITCH, MAX_PITCH, isWalkHeight, heightAtPosition, heightPosition } from './flight.js';
import {createWalkSurface} from './walk-surface.js';
import { configureFlightControls } from './flight-controls.js';
import { FrameMetrics } from './frame-metrics.js';
import { configurePlaceSearch } from './place-search.js';
import { wgsToSwiss } from './swiss-coordinates.js';
import { configureMapNavigation } from './map-navigation.js';
import { createGeographicLabels } from './geographic-labels.js';
import {flightDetailRadius,treeDetailRadius} from './near-detail-policy.js';
import {appearanceId,resolvedAppearance,validateAppearance} from './house-appearance.js';
import {configureOsmControls} from './osm.js';
import {createFrameLoop,renderingControls,renderingSettings} from './rendering.js';

const $=id=>document.getElementById(id),surface=$('viewport'),params=new URLSearchParams(location.search);
const modelId=params.get('model')==='swisstopo'?'swisstopo':params.get('model')==='original'?'original':$('model').value;
let flattened=params.get('flattened')!=='0';
let nearDetail=params.get('detail')!=='0';
const rendering=renderingSettings(params,matchMedia('(pointer: coarse)').matches||navigator.userAgentData?.mobile===true);
const loop=createFrameLoop(frame);
let materialDetail=params.get('materials')!=='0';
let detailSurface=params.get('detailSurface')==='1';
let flightRadius=flightDetailRadius(params.get('detailRadius'));
let treeRadius=treeDetailRadius(params.get('treeRadius'));
const housePercent=(key,max)=>params.has(key)&&Number.isFinite(+params.get(key))?clamp(Math.round(+params.get(key)),0,max):100;
let houseAppearance={lights:housePercent('houseLights',300)/100,ambient:housePercent('houseAmbient',200)/100,
  walls:/^#[0-9a-f]{6}$/i.test(params.get('houseWalls'))?params.get('houseWalls'):'#e9e7e2'};
let winter=params.get('winter')==='1';
const savedSnowLine=params.get('snowLine');
let snowLine=savedSnowLine!==null&&Number.isFinite(+savedSnowLine)?Math.round(clamp(+savedSnowLine,0,3500)/50)*50:1600;
const rendererId=modelId==='original'?'flytastic':'cesium';
const state={eye:[632,1,-173],yaw:Math.PI,pitch:-.03,roll:0};
const destinations={interlaken:[632,173,Math.PI,-.03],zermatt:[625,100,Math.PI,-.03],lucerne:[668,213,Math.PI,-.03]};
const keys=new Set(),metrics=new FrameMetrics();
let models,model,renderer,flight=null,resetting=true,resetId=0,failure='',notice='',noticeUntil=0;
let placeSearch,mapNavigation,geographicLabels,navigationMode='map',cameraSaveTimer;
const defaultWalkHeight=5,searchArrivalHeight=100,searchOffsetMeters=300;
let walkSurface,selectedHeight=650;
const walking=()=>isWalkHeight(Math.round(selectedHeight));
let reportOsm;
const creditLayers=new Set();
function overlayCredit(layer,visible){
  if(visible)creditLayers.add(layer);else creditLayers.delete(layer);
  $('overlay-credits').hidden=!creditLayers.size;
  $('flag-credits').hidden=!creditLayers.has('labels');
}
const camera=()=>({eye:[...state.eye],yaw:state.yaw,pitch:state.pitch,roll:state.roll,speed:+$('speed').value,destination:$('destination').value});
const groundAt=(x,y)=>walking()&&renderer.walkGround?renderer.walkGround(x,y):renderer.ground(x,y);
const ground=()=>groundAt(state.eye[0],-state.eye[2])??((flight?.lastGround??(state.eye[1]*1000-650))/1000);
function setText(id,text){const el=$(id);if(el.textContent!==text)el.textContent=text;}
function notify(text){
  const message=$('message'),hidden=!text;
  setText('message',text);
  if(message.hidden!==hidden)message.hidden=hidden;
}
function pauseFlight(){flight=null;keys.clear();controls.reset();navigationMode='map';$('fly').textContent='Start cruise →';}
function useFlightNavigation(){navigationMode=walking()?'walk':'flight';mapNavigation?.cancel();clearTimeout(cameraSaveTimer);}
function saveMapCamera(){
  loop.wake();
  // Only user input changes the target. Clearing a roof must not change mode.
  const terrain=groundAt(state.eye[0],-state.eye[2]);
  if(Number.isFinite(terrain))selectHeight(Math.round((state.eye[1]-terrain)*1000));
  clearTimeout(cameraSaveTimer);cameraSaveTimer=setTimeout(()=>{
    if(navigationMode!=='map'||resetting)return;
    const url=new URL(location.href);url.hash=cameraHash(camera());history.replaceState(null,'',url);
  },150);
}
function switchView(target,flat=flattened) {
  placeSearch?.cancelNavigation();
  const pose=camera();pauseFlight();
  if(!cameraInBounds(pose,models.find(m=>m.id===target).bounds)) {
    notice='This position is outside the selected map. Choose a departure first.';noticeUntil=performance.now()+7000;
    $('model').value=modelId;$('flattened').checked=flattened;return;
  }
  const url=new URL(location.href);url.searchParams.set('model',target);url.searchParams.set('flattened',flat?'1':'0');url.hash=cameraHash(pose);location.href=url.href;
}
$('model').value=modelId;$('flattened').checked=flattened;
$('swisstopo-settings').hidden=modelId!=='swisstopo';
$('near-detail').checked=nearDetail;
const houseNumbers=$('house-numbers');
houseNumbers.checked=params.get('houseNumbers')==='1';
function updateHouseNumbers(){
  houseNumbers.disabled=!nearDetail;
  renderer.setHouseNumbers(nearDetail&&houseNumbers.checked);
  $('house-number-status').hidden=!houseNumbers.checked;
}
houseNumbers.onchange=()=>{
  updateHouseNumbers();
  const url=new URL(location.href);
  if(houseNumbers.checked)url.searchParams.set('houseNumbers','1');else url.searchParams.delete('houseNumbers');
  history.replaceState(null,'',url);
};
$('flight-radius').value=flightRadius;$('flight-radius-value').textContent=`${flightRadius} m`;$('flight-radius-settings').hidden=!nearDetail;
$('flight-radius').oninput=()=>{flightRadius=flightDetailRadius($('flight-radius').value);$('flight-radius-value').textContent=`${flightRadius} m`;renderer?.setFlightRadius?.(flightRadius);updateTreeRadiusNote();};
$('flight-radius').onchange=()=>{const url=new URL(location.href);url.searchParams.set('detailRadius',flightRadius);history.replaceState(null,'',url);};
function updateTreeRadiusNote(){
  const note=$('tree-radius-note');
  note.hidden=treeRadius<=flightRadius;
  note.textContent=note.hidden?'':`Beim Gehen und im gesteuerten Flug begrenzt der Szenenradius die Sichtweite auf ${flightRadius} m.`;
}
const treeSlider=$('tree-radius');
treeSlider.value=treeRadius;
treeSlider.oninput=()=>{
  treeRadius=treeDetailRadius(treeSlider.value);
  $('tree-radius-value').textContent=`${treeRadius} m`;
  treeSlider.setAttribute('aria-valuetext',`${treeRadius} m`);
  updateTreeRadiusNote();
  renderer?.setTreeRadius?.(treeRadius);
};
treeSlider.oninput();
treeSlider.onchange=()=>{const url=new URL(location.href);url.searchParams.set('treeRadius',treeRadius);history.replaceState(null,'',url);};
for(const [key,id] of renderingControls){
  const input=$(id);
  input.checked=rendering[key];
  input.onchange=()=>{
    rendering[key]=input.checked;
    const url=new URL(location.href);url.searchParams.set(key,input.checked?'1':'0');
    // Original Flytastic renders to the default framebuffer. Its antialias
    // attribute is fixed when the WebGL context is created.
    if(key==='antialiasing'&&modelId==='original'){
      url.hash=cameraHash(camera());location.replace(url);return;
    }
    history.replaceState(null,'',url);
    if(key==='ao')renderer.setAmbientOcclusion(input.checked);
    if(key==='antialiasing')renderer.setAntialiasing(input.checked);
    loop.wake();
  };
}
$('building-materials').checked=materialDetail;
$('detail-surface').checked=detailSurface;$('detail-surface-label').hidden=$('detail-surface-note').hidden=!nearDetail;
$('house-debug').hidden=!nearDetail;
function updateHouseAppearance(save=false) {
  $('house-lights').value=Math.round(houseAppearance.lights*100);$('house-lights-value').textContent=`${Math.round(houseAppearance.lights*100)}%`;
  $('house-ambient').value=Math.round(houseAppearance.ambient*100);$('house-ambient-value').textContent=`${Math.round(houseAppearance.ambient*100)}%`;
  $('house-walls').value=houseAppearance.walls;$('house-walls-value').textContent=houseAppearance.walls;
  if(modelId==='swisstopo')renderer?.setHouseAppearance(houseAppearance);
  if(save) {
    const url=new URL(location.href);url.searchParams.set('houseLights',Math.round(houseAppearance.lights*100));
    url.searchParams.set('houseAmbient',Math.round(houseAppearance.ambient*100));url.searchParams.set('houseWalls',houseAppearance.walls);
    history.replaceState(null,'',url);
  }
}
updateHouseAppearance();
for(const [id,key] of [['house-lights','lights'],['house-ambient','ambient'],['house-walls','walls']]) {
  $(id).oninput=()=>{houseAppearance[key]=key==='walls'?$(id).value:+$(id).value/100;updateHouseAppearance();};
  $(id).onchange=()=>updateHouseAppearance(true);
}
$('house-appearance-reset').onclick=()=>{houseAppearance={lights:1,ambient:1,walls:'#e9e7e2'};updateHouseAppearance(true);};
$('building-materials').onchange=()=>{
  materialDetail=$('building-materials').checked;renderer.setMaterialDetail(materialDetail);
  const url=new URL(location.href);url.searchParams.set('materials',materialDetail?'1':'0');history.replaceState(null,'',url);
};
if(modelId==='swisstopo'&&nearDetail)$('flattened').checked=!detailSurface;
$('near-detail').onchange=()=>{
  nearDetail=$('near-detail').checked;renderer.setNearDetail(nearDetail,detailSurface);
  updateHouseNumbers();
  $('flight-radius-settings').hidden=!nearDetail;
  $('flattened').disabled=nearDetail;$('flattened').checked=nearDetail?!detailSurface:flattened;
  $('house-debug').hidden=!nearDetail;
  $('detail-surface-label').hidden=$('detail-surface-note').hidden=!nearDetail;
  const url=new URL(location.href);url.searchParams.set('detail',nearDetail?'1':'0');history.replaceState(null,'',url);
};
let selectedHouse,tapStart;const mapPointers=new Set();
// Some phone browsers retarget the selection tap's compatibility click to a
// button in the card that just appeared underneath the finger. Card actions
// require their own press; keyboard/assistive activation has click detail 0.
let houseCardPress=false;
document.addEventListener('pointerdown',e=>{houseCardPress=$('house-card').contains(e.target);},{capture:true});
document.addEventListener('pointercancel',()=>{houseCardPress=false;},{capture:true});
$('house-card').addEventListener('click',e=>{
  if(e.detail!==0&&!houseCardPress){e.preventDefault();e.stopImmediatePropagation();}
  houseCardPress=false;
},{capture:true});
const review=configureHouseReview(()=>renderer,()=>selectedHouse,houseActions);
const closeHouse=()=>{selectedHouse=null;review.reset();$('house-card').hidden=true;renderer?.highlightHouse?.(null);};
$('house-dismiss').onclick=closeHouse;
$('flight-controls-toggle').onclick=()=>{
  const collapsed=$('flight-controls').classList.toggle('collapsed');
  $('flight-controls-body').hidden=collapsed;
  controls.resize();
  $('flight-controls-label').hidden=!collapsed;
  $('flight-controls-toggle').setAttribute('aria-expanded',String(!collapsed));
  $('flight-controls-toggle').setAttribute('aria-label',collapsed?'Steuerung anzeigen':'Steuerung minimieren');
  if(!collapsed)$('flight-pad').focus({preventScroll:true});
};
$('view-menu').onclick=()=>{const open=$('view-options').hidden;$('view-options').hidden=!open;$('view-menu').setAttribute('aria-expanded',String(open));};
$('reset-menu').onclick=()=>{closeHouse();reset();};
document.addEventListener('pointerdown',e=>{if(!e.target.closest('#view-options,#view-menu')){$('view-options').hidden=true;$('view-menu').setAttribute('aria-expanded','false');}});
$('locate').onclick=()=>{
  if(!navigator.geolocation){notice='Standort wird von diesem Browser nicht unterstützt.';noticeUntil=performance.now()+7000;return;}
  $('locate').disabled=true;pauseFlight();
  const requestId=resetId;
  navigator.geolocation.getCurrentPosition(async position=>{
    try{
      if(requestId!==resetId)return;
      if(!renderer||resetting)throw Error('Die Landschaft lädt noch.');
      const {longitude,latitude}=position.coords;
      await navigatePlace({longitude,latitude,name:'Mein Standort'},defaultWalkHeight);
    }
    catch(e){notice=e.message;noticeUntil=performance.now()+7000;}finally{$('locate').disabled=false;loop.wake();}
  },()=>{$('locate').disabled=false;notice='Standort nicht verfügbar. Bitte Standortfreigabe und HTTPS prüfen.';noticeUntil=performance.now()+8000;loop.wake();},{enableHighAccuracy:true,timeout:15000,maximumAge:30000});
};
const clipboardKey='flytastic:house-appearance';
let houseClipboard,copying=false;
try{houseClipboard=validateAppearance(JSON.parse(sessionStorage.getItem(clipboardKey)));}catch{}
function houseActions(){
  const busy=Boolean(selectedHouse?.busy),disabled=busy||review.comparing;
  $('copy-house').disabled=copying||disabled;
  $('paste-house').disabled=copying||!houseClipboard||disabled;
  $('customize-house').disabled=disabled;
  review.setBusy(busy);
}
async function transferHouse(paste){
  const selection=selectedHouse;
  if(!selection||copying||selection.busy||(paste&&!houseClipboard))return;
  const {source}=selection,settings=houseClipboard;
  const status=text=>{if(selection===selectedHouse)$('house-geometry').textContent=text;};
  // Copy may still be reading the source when the next house is selected.
  if(!paste)copying=true;
  selection.busy=true;selection.action=true;houseActions();
  status(paste?'Einstellungen werden eingefügt …':'Einstellungen werden kopiert …');
  try{
    const url='/'+await appearanceId(source);
    const record=await houseRequest(url);
    if(!paste){
      const result=await selection.geometry;
      houseClipboard=resolvedAppearance(source,result.triangles,selection.style,record?.appearance);
      try{sessionStorage.setItem(clipboardKey,JSON.stringify(houseClipboard));}catch{}
      status('Einstellungen kopiert.');
      return;
    }
    const next=await houseRequest(url+'/save',{source,appearance:settings,baseRevision:record?.revision??0});
    renderer?.updateHouse?.({...next,source});
    review.saved();
    status('Eingefügt und gespeichert.');
  }catch(e){
    if(e.status===409)return status('Haus wurde inzwischen geändert. Bitte erneut prüfen.');
    if(e.status||e.message.includes('Sicherheitsprüfung'))return status(e.message);
    status(paste?'Einfügen fehlgeschlagen. Bitte erneut versuchen.':'Kopieren fehlgeschlagen. Bitte erneut versuchen.');
  }finally{
    if(!paste)copying=false;
    selection.busy=false;houseActions();
  }
}
$('copy-house').onclick=()=>transferHouse(false);
$('paste-house').onclick=()=>transferHouse(true);
$('customize-house').onclick=()=>{
  if(!selectedHouse)return;pauseFlight();
  const returnUrl=new URL(location.href);returnUrl.hash=cameraHash(camera());
  try{sessionStorage.setItem('flytastic:return',returnUrl.pathname+returnUrl.search+returnUrl.hash);}catch{}
  location.href=`/house-editor.html#${encodeURIComponent(JSON.stringify({...selectedHouse.source,view:selectedHouse.view}))}`;
};
surface.addEventListener('pointerdown',e=>{mapPointers.add(e.pointerId);if(mapPointers.size>1){tapStart=null;return;}tapStart={x:e.clientX,y:e.clientY,id:e.pointerId,moved:false};},{capture:true});
surface.addEventListener('pointermove',e=>{if(tapStart&&Math.hypot(e.clientX-tapStart.x,e.clientY-tapStart.y)>8)tapStart.moved=true;},{capture:true});
surface.addEventListener('pointercancel',e=>{mapPointers.delete(e.pointerId);tapStart=null;},{capture:true});
surface.addEventListener('pointerup',e=>{
  mapPointers.delete(e.pointerId);const tap=tapStart;tapStart=null;if(!tap||tap.id!==e.pointerId||tap.moved||e.button!==0||modelId!=='swisstopo'||resetting)return;
  const r=surface.getBoundingClientRect(),source=renderer.pickHouse?.(e.clientX-r.left,e.clientY-r.top);
  if(!source){closeHouse();return;}pauseFlight();
  const building={tile:{url:source.tile.url,frame:source.tile.frame,upAxis:source.tile.upAxis},part:source.part,feature:source.feature,members:source.members,buildingId:source.buildingId};
  const selection=selectedHouse={source:building,style:source.style,view:renderer.editorView?.(e.clientX-r.left,e.clientY-r.top)};
  $('house-card').hidden=false;$('house-identity').textContent=source.buildingId?`Gebäude ${source.buildingId}`:'Gebäude ausgewählt';
  $('house-geometry').textContent='Geometrie wird geladen …';
  review.select();houseActions();
  selection.geometry=import('./house-building.js').then(m=>m.extractBuilding({...building,roofs:source.roofs}));
  selection.geometry.then(result=>{
    if(selection!==selectedHouse)return;
    if(!selection.action)$('house-geometry').textContent='Dach, Wände und Fenster anpassen.';
    renderer.highlightHouse?.(result.triangles);
  }).catch(()=>{if(selection===selectedHouse&&!selection.action)$('house-geometry').textContent='Geometrie nicht verfügbar';});
  $('view-options').hidden=true;$('view-menu').setAttribute('aria-expanded','false');
},{capture:true});
$('detail-surface').onchange=()=>{
  detailSurface=$('detail-surface').checked;renderer.setNearDetail(nearDetail,detailSurface);
  $('flattened').checked=nearDetail?!detailSurface:flattened;
  const url=new URL(location.href);url.searchParams.set('detailSurface',detailSurface?'1':'0');history.replaceState(null,'',url);
};
$('winter').checked=winter;$('snow-line').value=snowLine;
function updateWinter(save=false) {
  $('snow-settings').hidden=!winter;$('snow-line-value').textContent=`${snowLine} m`;
  renderer?.setWinter(winter,snowLine);
  if(save) {
    const url=new URL(location.href);url.searchParams.set('winter',winter?'1':'0');url.searchParams.set('snowLine',snowLine);
    history.replaceState(null,'',url);
  }
}
updateWinter();
$('winter').onchange=()=>{winter=$('winter').checked;updateWinter(true);};
$('snow-line').oninput=()=>{snowLine=+$('snow-line').value;updateWinter(true);};
$('model').disabled=$('flattened').disabled=$('reset').disabled=true;
$('model').onchange=()=>switchView($('model').value);
$('flattened').onchange=()=>{
  flattened=$('flattened').checked;renderer.setFlattened(flattened);
  const url=new URL(location.href);url.searchParams.set('flattened',flattened?'1':'0');url.hash=cameraHash(camera());history.replaceState(null,'',url);
};
const controls=configureFlightControls({activate:()=>startFlight(false),brake:()=>{if(flight)flight.cruise=false;},setHeight:value=>{
  if(!renderer||resetting)return;
  selectHeight(Math.round(value));
  startFlight();
},setPitch:value=>{
  if(!renderer||resetting)return;
  loop.wake();
  useFlightNavigation();
  state.pitch=clamp(value,MIN_PITCH,MAX_PITCH);
  if(flight){flight.viewPitch=state.pitch;flight.state.pitch=state.pitch;}
}});
function sampleGround(east,north) {
  const [w,s,e,n]=model.bounds;
  if(east/1000<w||east/1000>e||north/1000<s||north/1000>n)return undefined;
  const value=groundAt(east/1000,north/1000);return Number.isFinite(value)&&value>0?value*1000:undefined;
}
const sampleRoof=modelId==='swisstopo'?(east,north)=>walkSurface?.sample(east,north):undefined;
function selectHeight(value){
  const previous=walking();
  selectedHeight=clamp(value,2,2000);
  const targetHeight=Math.round(selectedHeight);
  $('target-height').textContent=targetHeight.toLocaleString();
  flight?.setTargetHeight(targetHeight);
  if(flight&&previous!==walking()){
    navigationMode=walking()?'walk':'flight';
    $('fly').textContent=walking()?'Pause walk Ⅱ':'Pause flight Ⅱ';
  }
}
function startFlight(cruise=false) {
  if(!renderer||resetting)return false;
  loop.wake();
  if(!flight) {
    const height=sampleGround(state.eye[0]*1000,-state.eye[2]*1000);if(!walking()&&!Number.isFinite(height))return false;
    flight=new FlightController({east:state.eye[0]*1000,north:-state.eye[2]*1000,height:state.eye[1]*1000,heading:state.yaw,pitch:state.pitch,roll:state.roll},sampleGround,model.bounds.map((v,i)=>v*1000+(i<2?50:-50)),sampleRoof);
    flight.lastGround=height;
    flight.setTargetHeight(Math.round(selectedHeight));
  }
  useFlightNavigation();
  if(cruise)flight.cruise=true;$('fly').textContent=walking()?'Pause walk Ⅱ':'Pause flight Ⅱ';return true;
}
async function reset(pose=null,place=null,isCurrent=()=>true) {
  loop.wake();
  if(!place)placeSearch?.cancelNavigation();
  mapNavigation?.cancel();clearTimeout(cameraSaveTimer);
  const id=++resetId;pauseFlight();notice='';noticeUntil=0;resetting=true;$('fly').disabled=$('reset').disabled=true;
  let [x,y,yaw,pitch]=destinations[$('destination').value];
  if(place){x=place.east;y=place.north;yaw=state.yaw;pitch=0;}
  try {
    const focusHeight=Number.isFinite(place?.focusNorth)?await renderer.prepare(x,place.focusNorth):undefined;
    if(id!==resetId||!isCurrent())return false;
    const height=await renderer.prepare(pose?.eye?.[0]??x,-(pose?.eye?.[2]??-y));
    if(id!==resetId||!isCurrent())return false;
    if(place&&(!Number.isFinite(height)||height<=0))throw Error('No terrain is available for this place in the selected version.');
    const altitude=height+(place?place.arrivalHeight/1000:.65);
    if(Number.isFinite(focusHeight)){
      yaw=0;pitch=Math.atan2(focusHeight-altitude,place.focusNorth-y);
    }
    state.eye=pose?.eye?[...pose.eye]:[x,altitude,-y];state.yaw=pose?.yaw??yaw;state.pitch=pose?.pitch??clamp(pitch,MIN_PITCH,MAX_PITCH);state.roll=pose?.roll??0;
    selectHeight(Math.round((state.eye[1]-height)*1000));
    renderer.reset(state);failure='';
    if(!pose?.eye){const url=new URL(location.href);url.hash=place?cameraHash(camera()):'';history.replaceState(null,'',url);}
    document.title=place?`Flytastic · ${place.name}`:'Flytastic — Swiss terrain explorer';
    return true;
  } catch(error){if(id===resetId&&isCurrent()){if(place)throw error;failure=`Terrain unavailable: ${error.message}. Reset view to retry.`;}return false;}
  finally{if(id===resetId){resetting=false;$('reset').disabled=false;$('fly').disabled=Boolean(failure);loop.wake();}}
}
async function navigatePlace(place,arrivalHeight,isCurrent,facePlace=false) {
  const [east,north]=wgsToSwiss(place.longitude,place.latitude);
  const target={...place,east:east/1000,north:north/1000,arrivalHeight};
  if(!cameraInBounds({eye:[target.east,1,-target.north]},model.bounds))throw Error(`This place is outside the selected map. ${modelId==='original'?'Try the Swisstopo version.':'Choose another place in Switzerland.'}`);
  if(facePlace){
    target.focusNorth=target.north;
    target.north=Math.max(model.bounds[1]+.05,target.north-searchOffsetMeters/1000);
  }
  if(!await reset(null,target,isCurrent))return false;
  startFlight();
  $('flight-pad').focus({preventScroll:true});
  return true;
}
window.flytasticMetrics={reset:()=>metrics.reset(),snapshot:()=>metrics.snapshot()};
if(globalThis.PerformanceObserver&&PerformanceObserver.supportedEntryTypes.includes('longtask'))new PerformanceObserver(list=>{
  if(!document.hidden)for(const entry of list.getEntries())metrics.longTask(entry.duration);
}).observe({type:'longtask'});
window.addEventListener('blur',()=>{pauseFlight();mapNavigation?.cancel();loop.wake();});
document.addEventListener('visibilitychange',()=>{metrics.previous=frame.previous=undefined;if(document.hidden)pauseFlight();else loop.wake();});
window.addEventListener('resize',()=>{controls.resize();loop.wake();});
for(const event of ['pointerdown','pointerup','pointercancel','click','input','change','toggle','keydown','keyup']){
  document.addEventListener(event,loop.wake,true);
}
window.addEventListener('keydown',e=>{
  if(e.defaultPrevented||e.ctrlKey||e.metaKey||e.altKey)return;
  if(e.code==='Escape'){e.preventDefault();pauseFlight();return;}
  if(e.target.closest('input,select,button,summary,textarea,[contenteditable]'))return;
  // Focused sliders consume their own arrows. WASD and Q/E work at every height.
  if(e.code==='Space'){e.preventDefault();if(!e.repeat){if(flight)flight.cruise=!flight.cruise;else startFlight(true);}return;}
  if(['KeyW','KeyA','KeyS','KeyD','KeyQ','KeyE','ArrowLeft','ArrowRight','ArrowUp','ArrowDown'].includes(e.code)) {
    e.preventDefault();if(!startFlight(false))return;keys.add(e.code);if(e.code==='KeyS'||e.code==='ArrowDown')flight.cruise=false;
  }
});
window.addEventListener('keyup',e=>keys.delete(e.code));
$('speed').oninput=()=>{$('speed-value').textContent=`${$('speed').value} km/h`;};
function frame(now,resuming) {
  if(resuming)frame.previous=metrics.previous=undefined;
  if(!document.hidden)metrics.frame(now);else metrics.previous=undefined;
  const dt=Math.min((now-frame.previous)/1000,.2)||0;frame.previous=now;
  const lift=Number(keys.has('KeyE'))-Number(keys.has('KeyQ'));
  if(flight&&lift&&!resetting)selectHeight(heightAtPosition(heightPosition(selectedHeight)+lift*dt/6));
  const targetHeight=Math.round(selectedHeight),input=controls.input(dt,targetHeight);
  // Keep view-based scenery while walking, even when the joystick is released.
  state.walking=Boolean(flight?.walking);
  const steering=input.held||keys.size>0||Boolean(flight?.cruise);
  renderer?.setFlightControlled?.(!walking()&&steering,state.walking);
  // Prepare a potential landing while flying low, without discarding recent
  // street coverage on a pause or a brief climb above 200 m.
  if(flight&&targetHeight<=200&&sampleRoof){
    walkSurface??=createWalkSurface();
    const climbing=flight.walking&&(lift>0||input.raising)&&flight.state.velocity>0;
    const ahead=climbing?heightAtPosition(heightPosition(selectedHeight)+1/6):targetHeight;
    const {east,north,heading,velocity}=flight.state;
    const braking=!flight.cruise&&!keys.has('KeyW')&&!keys.has('ArrowUp')&&!(input.held&&input.y>.02);
    walkSurface.update(east,north,now,targetHeight,heading,velocity*flight.speed/3.6,{ahead,braking});
  }else walkSurface?.suspend();
  const previousHeight=state.eye[1];
  if(flight&&!resetting) {
    flight.speedLimit=+$('speed').value;
    flight.x=keys.has('KeyD')||keys.has('ArrowRight')?1:keys.has('KeyA')||keys.has('ArrowLeft')?-1:input.x;
    flight.y=keys.has('KeyS')||keys.has('ArrowDown')?0:keys.has('KeyW')||keys.has('ArrowUp')?1:input.y;
    flight.step(dt);const s=flight.state;state.eye=[s.east/1000,s.height/1000,-s.north/1000];state.yaw=s.heading;state.pitch=s.pitch;state.roll=s.roll;
    if(flight.boundaryReached){pauseFlight();notice='Reached the edge of this map. Choose another departure.';noticeUntil=now+7000;}
  }
  const clearance=state.eye[1]-ground();
  state.near=state.walking||clearance<.101 ? .15 : 30;
  controls.render({x:flight?.x??0,y:flight?.y??0,clearance:targetHeight,pitch:state.pitch});
  const status=renderer.frame(state,now),error=failure||status.error;
  reportOsm?.(status.osm);
  try{geographicLabels?.frame(state,now,clearance);}catch(error){console.warn('Geographic labels disabled:',error);geographicLabels?.dispose();geographicLabels=null;$('overlay-status').textContent='Geographic labels unavailable.';$('village-names').disabled=$('mountain-peaks').disabled=true;overlayCredit('labels',false);}
  setText('position',`${state.eye[0].toFixed(2)} E / ${(-state.eye[2]).toFixed(2)} N`);
  const altitude=Math.round(state.eye[1]*1000).toLocaleString(),speed=flight?flight.state.velocity*flight.speed:0;
  setText('mobile-height',altitude);
  setText('mobile-speed',Math.round(speed).toLocaleString());
  setText('altitude',`${altitude} m`);
  setText('heading',`${((state.yaw*180/Math.PI%360+360)%360).toFixed(0).padStart(3,'0')}°`);
  const walkNotice=flight?.waiting?(walkSurface?.error?'Walking surface unavailable · retrying…':'Loading walking surface…'):'';
  setText('stats',status.description);
  notify(error||walkNotice||(resetting?'Loading departure…':'')||(now<noticeUntil?notice:''));
  if(modelId==='swisstopo') {
    const d=status.nearDetail;
    if(houseNumbers.checked){
      const numbers=geographicLabels?.status.houseNumbers;
      const text=!nearDetail?'Häuser und Bäume aktivieren.':numbers?.error?'Hausnummern teilweise nicht verfügbar.':
        numbers?.loading?'Hausnummern werden geladen …':'Bis 300 m Entfernung · ©swisstopo';
      if($('house-number-status').textContent!==text)$('house-number-status').textContent=text;
    }
    setText('near-detail-status',!nearDetail?'':d?.error?`Scenery unavailable: ${d.error}`:!d?.active?'Loading scenery…':d.mode==='flight'?`Flight scenery · ${flightRadius} m radius${d.readyTiles?'':' · loading…'}`:d.readyTiles?'View-based scenery ready.':'Loading visible scenery…');
  }
  window.flytastic={...status,ready:!resetting,model:modelId,rendererId,navigationMode,winter,snowLine,labels:geographicLabels?.status,flattened:modelId==='swisstopo'?flattened:undefined,eye:[...state.eye],yaw:state.yaw,pitch:state.pitch,roll:state.roll,flightActive:Boolean(flight),clearance,error,
    walking:walking(),walkWaiting:flight?.waiting??false,targetHeight,speed};
  if(!rendering.renderOnDemand)return true;
  if(now<noticeUntil)loop.wakeAt(noticeUntil);
  // A released stick can still leave momentum, bank or a climb to finish.
  const moving=flight&&(speed||flight.waiting||Math.abs(flight.state.turn)>.00001||
    Math.abs(state.roll)>.00001||Math.abs(state.eye[1]-previousHeight)>dt*.000001);
  return Boolean(steering||moving||renderer.needsFrame||geographicLabels?.pending);
}
window.flytasticSession={camera,sampleHeight:(east,north)=>renderer.ground(east,north)*1000,
  diagnostics:()=>({...renderer.diagnostics(),renderOnDemand:rendering.renderOnDemand,sleeping:loop.sleeping})};
async function boot() {
  const response=await fetch('/api/models');if(!response.ok)throw Error('Could not load the model list');models=await response.json();
  model=models.find(m=>m.id===modelId);if(!model?.available)throw Error('Original Flytastic data is unavailable. Restore GEODAT or select Swisstopo.');
  for(const option of $('model').options)option.disabled=!models.find(m=>m.id===option.value)?.available;
  $('model-credit').textContent=model.attribution;
  $('model-description').textContent=modelId==='original'?'The original Flytastic landscape and renderer.':'Live swisstopo imagery and terrain across Switzerland.';
  $('terrain-caption').textContent=modelId==='original'?'ORIGINAL FLYTASTIC':'SWISSTOPO · CESIUM';
  const module=modelId==='original'?await import('./renderers/flytastic.js'):await import('./renderers/cesium.js');
  renderer=module.createRenderer({canvas:$('scene'),host:$('cesium-scene'),credits:$('renderer-credits'),rendering,loop});await renderer.init({model,flattened});
  updateHouseAppearance();
  if(modelId==='swisstopo'){
    review.init();renderer.setMaterialDetail(materialDetail);
    renderer.setFlightRadius(flightRadius);$('flight-radius').disabled=false;
    renderer.setTreeRadius(treeRadius);treeSlider.disabled=params.get('treeDetail')==='0';
    $('ambient-occlusion').disabled=!renderer.ambientOcclusion.supported;
    $('ambient-occlusion').checked=renderer.ambientOcclusion.enabled;
    $('building-materials').disabled=false;
  }else $('ambient-occlusion').parentElement.hidden=true;
  for(const [key,id] of renderingControls)if(key!=='ao')$(id).disabled=false;
  if(modelId==='swisstopo'&&nearDetail)renderer.setNearDetail(true,detailSurface);
  updateWinter();
  $('winter').disabled=$('snow-line').disabled=false;
  const saved=readCamera(location.hash),pose=saved&&cameraInBounds(saved,model.bounds)?saved:null;
  if(pose){if(Object.hasOwn(destinations,pose.destination))$('destination').value=pose.destination;$('speed').value=pose.speed;$('speed').oninput();}
  await reset(pose);$('model').disabled=false;$('flattened').disabled=modelId==='swisstopo'&&nearDetail;$('near-detail').disabled=modelId!=='swisstopo';controls.enable();
  $('detail-surface').disabled=modelId!=='swisstopo';
  for(const id of ['house-lights','house-ambient','house-walls','house-appearance-reset'])$(id).disabled=modelId!=='swisstopo';
  geographicLabels=createGeographicLabels(renderer,visible=>overlayCredit('labels',visible),loop.wake);
  if(modelId==='swisstopo')updateHouseNumbers();
  if(modelId==='swisstopo')reportOsm=configureOsmControls(renderer,visible=>overlayCredit('osm',visible));
  placeSearch=configurePlaceSearch((place,isCurrent)=>navigatePlace(place,searchArrivalHeight,isCurrent,true),
    id=>geographicLabels?.villagesInMunicipality(id)??[]);
  $('place-search').disabled=false;
  mapNavigation=configureMapNavigation({element:surface,state,lockMousePan:rendererId==='cesium',
    ground:groundAt,bounds:()=>model.bounds,isWalkMode:walking,
    pick:(x,y)=>renderer.pickTerrain?.(x,y),enabled:()=>navigationMode==='map'&&!resetting,
    activate:()=>{if(resetting)return false;pauseFlight();placeSearch.cancelNavigation();return true;},onChange:saveMapCamera,
  });
  $('fly').onclick=()=>{if(flight)pauseFlight();else startFlight(true);$('flight-pad').focus();};
  $('reset').onclick=()=>reset();$('destination').onchange=()=>reset();loop.start();
}
window.addEventListener('pagehide',()=>{loop.stop();walkSurface?.dispose();geographicLabels?.dispose();renderer?.dispose();});
window.addEventListener('pageshow',event=>{if(event.persisted)location.reload();});
boot().catch(error=>{console.error(error);notify(error.message);$('stats').textContent='Unable to start';$('model').disabled=false;window.flytastic={ready:false,error:error.message};});
