import {frameCorners,homography,project,remapFaceEdits,faceToAtlas,faceSignature,pickFace,sub,prepareHouse,hasHouseUvs,surfaceKind,faceColorKey,faceBaseColor} from './house-geometry.js';
import {bakeAtlas,readImage,flattenAtlas} from './house-atlas.js';
import {createHouseViews} from './house-views.js';
import {PHOTO_FRAME,projectedEdits,facingFaces,visibleProjectedEdges,drawVisibleEdges,reframeProjectionHandles,projectedSelectionFrame} from './house-projection.js';
import {sourceKey} from './house-source.js';
import {compactHouse,expandHouse} from './house-layout.js';
import {extractBuilding,demoTriangles} from './house-building.js';
import {createFaceSelectionBrush,SELECTION_BRUSH_RADIUS} from './house-selection.js';
import {createHousePhotos} from './house-photos.js';
import {houseGlb} from './house-export.js';

const $=id=>document.getElementById(id),C=window.Cesium,canvas=$('alignment'),ctx=canvas.getContext('2d');
const api='/api/house-textures';
let source,id,house,record,user,faceId,image,imageUrl,handles,dirty=false,busy=false,previewVersion=0;
const housePhotos=createHousePhotos({getSource:()=>source,onChoose:loadPhoto,blocked:()=>busy||loadingPhoto||!house});
$('house-photos').onclick=housePhotos.open;
let view={scale:1,x:0,y:0},drag,handleSize,canvasDpr=devicePixelRatio,selectionBrush;
let launchView;
let photoLoad=0,loadingPhoto=false,baseline=0;
let geometryKey,geometryPromise;
let preparationMode;
let openingTexture,savedTexture;
let colors={},savedColors={},resetTextures=false,colorDirty=false;
const colorsChanged=()=>colorDirty;
let workingTexture;const stagedFaces=new Set(),selectedFaces=new Set();
const clearedFaces=new Set(),textureHistory=[];
function textureSnapshot(){return {texture:workingTexture,staged:[...stagedFaces],cleared:[...clearedFaces],resetTextures,dirty};}
function rememberTexture(snapshot){textureHistory.push(snapshot);if(textureHistory.length>5)textureHistory.shift();}
function clearTextureHistory(){clearedFaces.clear();textureHistory.length=0;}
const selectedFrame=()=>views.projection?PHOTO_FRAME:undefined;
function geometryFor(selected) {
  const key=sourceKey(selected);
  if(key!==geometryKey){geometryKey=key;geometryPromise=extractBuilding(selected).then(r=>r.triangles);}
  return geometryPromise;
}
const face=()=>house?.faces.find(f=>f.id===faceId);
const message=(text,error=false)=>{for(const id of ['status','review-status','color-status']){$(id).textContent=text;$(id).dataset.error=error;}};
async function request(route='',data,method='POST') {
  const response=await fetch(api+route,data===undefined?{}:{method,headers:{'Content-Type':'application/json'},body:JSON.stringify(data)});
  const result=await response.json();if(!response.ok)throw Error(result.error||'Request failed.');
  if(result?.house?.compact)result.house=expandHouse(result.house,await geometryFor(result.source||source));return result;
}
const guard=fn=>async(...args)=>{try{await fn(...args);}catch(e){message(e.message,true);}};
const asData=blob=>new Promise((resolve,reject)=>{const r=new FileReader();r.onload=()=>resolve(r.result);r.onerror=()=>reject(Error('Could not read image.'));r.readAsDataURL(blob);});
function controls() {
  const readonly=Boolean(record&&record.slot!=='draft');
  const colorBlocked=!house||busy||loadingPhoto||readonly;
  $('open-autocomplete').disabled=colorBlocked;
  for(const key of ['face-color','face-hex','reset-textures','select-roofs','select-walls','select-color'])$(key).disabled=colorBlocked;
  $('face-eyedropper').disabled=colorBlocked||!window.EyeDropper;
  $('set-color').disabled=colorBlocked||!selectedFaces.size;
  $('color-from-face').disabled=colorBlocked||!selectedFaces.size;
  $('color-selection-count').textContent=`${selectedFaces.size} selected faces`;
  $('eyedropper-help').hidden=Boolean(window.EyeDropper);
  $('undo-textures').disabled=colorBlocked||!textureHistory.length;
  const target=views.projection&&facingFaces(house,views.projection).some(f=>selectedFaces.has(f.id));
  $('set').disabled=!house||!image||!handles||!target||busy||loadingPhoto||readonly;
  $('save').disabled=(!stagedFaces.size&&!resetTextures&&!colorsChanged())||busy||loadingPhoto||readonly;
  $('select-all').disabled=!house||!views.projection||busy||loadingPhoto||readonly;
  $('deselect-all').disabled=!selectedFaces.size||busy||loadingPhoto||readonly;
  $('download-glb').disabled=!house||busy||loadingPhoto;
  viewer.scene.screenSpaceCameraController.enableInputs=!busy&&!selectionBrush;
  $('publish').disabled=!user||!record||!record.pendingReview||record.slot!=='draft'||busy;
  $('faces').disabled=busy;$('camera').disabled=$('file').disabled=busy||loadingPhoto||!house;$('back-to-flytastic').setAttribute('aria-disabled',String(busy));
  $('publish').textContent='Freigeben';$('discard').disabled=!user||!record||!record.pendingReview||record.slot!=='draft'||busy;$('inspect-approved').disabled=!record?.finalized||busy||loadingPhoto;$('inspect-draft').disabled=!record||busy||loadingPhoto;$('reload').disabled=busy||loadingPhoto;
  $('identity').textContent=user?'Hosting owner':'Everyone can contribute';
  $('revision').textContent=record?`${record.slot==='rendered'?'Freigegeben':'Entwurf'} ${record.revision} · ${record.pendingReview?'wartet auf Prüfung':'freigegeben'}`:'Noch nicht gespeichert';
  $('logout').hidden=!user;
  $('upgrade-uvs').hidden=!house||!hasHouseUvs(house)||house.version>=3;
  $('upgrade-uvs').disabled=!record||busy||record.slot!=='draft';
  $('owner-access').hidden=Boolean(user);$('owner-review').hidden=!user;$('selected-face').disabled=!user||busy;$('selected-face').style.pointerEvents=user?'auto':'none';
}
const viewer=new C.Viewer('building-view',{baseLayer:false,baseLayerPicker:false,geocoder:false,homeButton:false,sceneModePicker:false,navigationHelpButton:false,animation:false,timeline:false,fullscreenButton:false,infoBox:false,selectionIndicator:false,skyBox:false,skyAtmosphere:false});
// Selecting faces must not invoke Cesium's automatic double-click zoom.
viewer.screenSpaceEventHandler.removeInputAction(C.ScreenSpaceEventType.LEFT_DOUBLE_CLICK);
viewer.scene.backgroundColor=C.Color.fromCssColorString('#223b44');viewer.scene.screenSpaceCameraController.minimumZoomDistance=1;
viewer.scene.renderError.addEventListener((scene,error)=>message(`3D preview: ${error.message}`,true));
const views=createHouseViews(C,viewer);
views.onProjection=projection=>{
  if(image&&!handles&&selectedFrame()){resetHandles();return;}
  if(handles&&projection){
    const size=projection.screenSize;
    if(handleSize&&size.some((v,i)=>Math.abs(v/handleSize[i]-1)>1e-9)){
      try{handles=reframeProjectionHandles(handles,handleSize,size);handleSize=[...size];}catch(e){message(e.message,true);}
    }
  }
  draw();controls();
};
function resetView(){views.reset();}
function outline() {
  views.outline(house);
}
async function updateSavedTexture() {
  if(!house)return;
  const version=++previewVersion,currentHouse=house;
  const url=record?.atlas;
  let texture=savedTexture?.url===url?savedTexture?.data:undefined;
  if(!texture&&url) {
    const response=await fetch(url);if(!response.ok)throw Error('Reload the draft before editing.');
    texture=await asData(await response.blob());
  }
  colors={...record?.colors};savedColors={...colors};colorDirty=false;syncColors();resetTextures=false;
  if(version!==previewVersion)return;savedTexture={url,data:texture};
  openingTexture??=texture;
  await views.preview(currentHouse,texture);if(version!==previewVersion)return;
  if(texture)$('atlas-preview').src=url||texture;else $('atlas-preview').removeAttribute('src');
}
async function previewWorkingTexture(){
  const data=resetTextures?undefined:workingTexture?.toDataURL('image/png')||savedTexture?.data;
  await views.preview(house,data);if(data)$('atlas-preview').src=data;else $('atlas-preview').removeAttribute('src');
}
function syncColors(){views.setColors(colors);}
function changeSwatch(value){
  if(!/^#[a-fA-F0-9]{6}$/.test(value)){message('Enter a color as #rrggbb.',true);$('face-hex').value=$('face-color').value;return;}
  $('face-color').value=$('face-hex').value=value.toLowerCase();
}
$('open-autocomplete').onclick=()=>{controls();$('autocomplete').showModal();};
$('close-autocomplete').onclick=()=>$('autocomplete').close();
$('face-color').oninput=()=>changeSwatch($('face-color').value);
$('face-hex').onchange=()=>changeSwatch($('face-hex').value);
$('color-from-face').onclick=()=>{
  if($('color-from-face').disabled)return;
  const first=house.faces.find(f=>f.id===selectedFaces.values().next().value);
  if(first)changeSwatch(faceBaseColor(house,first,colors));
};
$('face-eyedropper').onclick=guard(async()=>{
  if($('face-eyedropper').disabled)return;
  const picking=new EyeDropper().open();busy=true;controls();
  try{const {sRGBHex}=await picking;changeSwatch(sRGBHex);message('Screen color picked. Choose Set color to apply it.');}
  catch(e){if(e.name!=='AbortError')throw e;}
  finally{busy=false;controls();}
});
$('set-color').onclick=()=>{
  if($('set-color').disabled)return;
  for(const face of house.faces)if(selectedFaces.has(face.id))colors[faceColorKey(house,face)]=$('face-color').value;
  colorDirty=JSON.stringify(colors)!==JSON.stringify(savedColors);
  syncColors();dirty=true;controls();message(`Color applied to ${selectedFaces.size} faces. Save to keep the changes.`);
};
$('reset-textures').onclick=guard(async()=>{
  if($('reset-textures').disabled)return;busy=true;controls();
  try{
    rememberTexture(textureSnapshot());workingTexture=undefined;resetTextures=true;stagedFaces.clear();
    clearedFaces.clear();for(const f of house.faces)clearedFaces.add(f.id);
    dirty=true;await previewWorkingTexture();message('Photo textures reset. Face colors are unchanged. Undo is available.');
  }finally{busy=false;controls();}
});
$('undo-textures').onclick=guard(async()=>{
  if($('undo-textures').disabled)return;busy=true;controls();
  try{
    const previous=textureHistory.pop();workingTexture=previous.texture;resetTextures=previous.resetTextures;dirty=previous.dirty||colorsChanged();
    stagedFaces.clear();previous.staged.forEach(id=>stagedFaces.add(id));clearedFaces.clear();previous.cleared.forEach(id=>clearedFaces.add(id));
    await previewWorkingTexture();message('Texturänderung rückgängig gemacht · Farben beibehalten.');
  }finally{busy=false;controls();}
});
// Keep the alignment frame fixed in the panel while moving/scaling the photo.
// Handles remain in photo pixels so preview and saving use the same mapping.
function setPhotoView(next) {
  if(handles){
    handles=handles.map(([x,y])=>[(x*view.scale+view.x-next.x)/next.scale,(y*view.scale+view.y-next.y)/next.scale]);
    dirty=true;controls();
  }
  view=next;
}
function fit() {
  if(!image)return;const scale=Math.max(.001,Math.min((canvas.width-60)/image.width,(canvas.height-60)/image.height));
  setPhotoView({scale,x:(canvas.width-image.width*scale)/2,y:(canvas.height-image.height*scale)/2});draw();
}
function syncHandle() {
  const p=selectionHandles()[+$('handle').value];$('handle-x').value=p?Math.round(p[0]):'';$('handle-y').value=p?Math.round(p[1]):'';
}
function selectionHandles() {
  const frame=projectedSelectionFrame(house,selectedFaces,views.projection);
  if(!handles||!frame)return [];
  const h=homography(PHOTO_FRAME,handles);return frame.map(p=>project(h,p));
}
function setSelectionHandles(next) {
  const frame=projectedSelectionFrame(house,selectedFaces,views.projection);if(!frame)return;
  const h=homography(frame,next),whole=PHOTO_FRAME.map(p=>project(h,p));
  homography(PHOTO_FRAME,whole);handles=whole;dirty=true;controls();
}
function draw() {
  $('photo-dropzone').classList.toggle('has-photo',Boolean(image));
  ctx.clearRect(0,0,canvas.width,canvas.height);if(!image){syncHandle();return;}
  ctx.save();ctx.translate(view.x,view.y);ctx.scale(view.scale,view.scale);ctx.drawImage(image,0,0);
  const shown=selectionHandles();
  if(handles) {
    try {
      const frame=selectedFrame();if(!frame){ctx.restore();syncHandle();return;}
      const h=homography(PHOTO_FRAME,handles);
      ctx.save();ctx.setTransform(1,0,0,1,0,0);
      const transform=p=>{const uv=[(p[0]-frame[0][0])/(frame[1][0]-frame[0][0]),(p[1]-frame[0][1])/(frame[3][1]-frame[0][1])];if(h[6]*uv[0]+h[7]*uv[1]+1<=1e-6)return undefined;const q=project(h,uv);return [q[0]*view.scale+view.x,q[1]*view.scale+view.y];};
      if(views.projection){
        drawVisibleEdges(ctx,visibleProjectedEdges(house,views.projection),transform,1.5*devicePixelRatio);
        for(const id of selectedFaces)drawVisibleEdges(ctx,visibleProjectedEdges(house,views.projection,512,id),transform,2.5*devicePixelRatio,'#ff8a1c');
      }
      ctx.restore();
      ctx.beginPath();shown.forEach((p,i)=>ctx[i?'lineTo':'moveTo'](...p));ctx.closePath();ctx.strokeStyle='#ffffff88';ctx.setLineDash([6/view.scale,6/view.scale]);ctx.stroke();ctx.setLineDash([]);
    }catch{}
    shown.forEach((p,i)=>{ctx.beginPath();ctx.arc(...p,Math.max(10,14*canvas.width/canvas.clientWidth)/view.scale,0,Math.PI*2);ctx.fillStyle=i===+$('handle').value?'#fff':'#ff8a1c';ctx.fill();ctx.strokeStyle='#112c38';ctx.stroke();ctx.font=`bold ${12/view.scale}px system-ui`;ctx.textAlign='center';ctx.textBaseline='middle';ctx.fillStyle='#102b38';ctx.fillText(i+1,...p);});
  }ctx.restore();syncHandle();
}
function resetHandles() {
  if(!image)return;
  const frame=selectedFrame();if(!frame){handles=undefined;draw();controls();return;}
  const [width,height]=views.projection.screenSize;
  handleSize=[width,height];
  const rect=canvas.getBoundingClientRect(),pixelX=canvas.width/rect.width,pixelY=canvas.height/rect.height;
  // One CSS pixel in the left view is one CSS pixel in the photo view. Center
  // the mesh here, without fitting or stretching it to this panel's bounds.
  handles=frame.map(([x,y])=>[
    (canvas.width/2+(x-.5)*width*pixelX-view.x)/view.scale,
    (canvas.height/2+(y-.5)*height*pixelY-view.y)/view.scale,
  ]);
  dirty=true;draw();controls();
}
async function selectFace(selected,reset=false,add=false) {
  if(busy||(loadingPhoto&&!reset))return;
  const changed=!add&&(faceId!==selected||selectedFaces.size!==1||!selectedFaces.has(selected));
  if(reset){photoLoad++;loadingPhoto=false;image=imageUrl=handles=undefined;workingTexture=undefined;stagedFaces.clear();clearTextureHistory();resetTextures=false;openingTexture=undefined;dirty=false;$('provenance').value='';}
  faceId=selected;$('faces').value=selected;
  if(!add||reset)selectedFaces.clear();if(selected)selectedFaces.add(selected);
  outline();views.selectFaces([...selectedFaces]);
  if(changed&&image){handles=undefined;$('handle').value='0';fit();resetHandles();}else draw();
  controls();alignmentMessage();
}
function alignmentMessage(){message(`${selectedFaces.size} Flächen gewählt · Klick schaltet um · Umschalt + Ziehen malt die Auswahl.`);}
function refreshSelection(){
  if(!selectedFaces.has(faceId))faceId=[...selectedFaces].at(-1);
  $('faces').value=faceId||'';views.selectFaces([...selectedFaces]);draw();controls();alignmentMessage();
}
$('faces').onchange=guard(()=>selectFace($('faces').value));
$('select-all').onclick=()=>{
  if($('select-all').disabled)return;selectedFaces.clear();
  for(const f of facingFaces(house,views.projection))selectedFaces.add(f.id);
  faceId=[...selectedFaces][0];views.selectFaces([...selectedFaces]);draw();controls();alignmentMessage();
};
for(const [button,kind] of [['select-roofs','roof'],['select-walls','wall']])$(button).onclick=()=>{
  if($(button).disabled)return;selectedFaces.clear();
  for(const f of house.faces)if(surfaceKind(house,f)===kind)selectedFaces.add(f.id);
  faceId=[...selectedFaces][0];refreshSelection();
};
$('select-color').onclick=()=>{
  if($('select-color').disabled)return;
  const color=$('face-color').value.toLowerCase();selectedFaces.clear();
  for(const f of house.faces)if(faceBaseColor(house,f,colors).toLowerCase()===color)selectedFaces.add(f.id);
  faceId=selectedFaces.values().next().value;refreshSelection();
};
$('deselect-all').onclick=()=>{
  if($('deselect-all').disabled)return;selectedFaces.clear();faceId=undefined;
  views.selectFaces([]);draw();controls();alignmentMessage();
};
async function loadPhoto(file) {
  if(!file)return;
  if(busy)throw Error('Wait for the current save to finish before loading another photo.');
  if(!house)throw Error('Wait for the building to load.');
  const formats={jpg:'image/jpeg',jpeg:'image/jpeg',png:'image/png',webp:'image/webp'};
  const type=file.type==='image/jpg'?'image/jpeg':file.type||formats[file.name.split('.').pop().toLowerCase()];
  if(!Object.values(formats).includes(type))throw Error('Choose a JPEG, PNG, or WebP photo.');
  if(file.size>30*1024*1024)throw Error('Das Foto darf höchstens 30 MiB gross sein.');
  const generation=++photoLoad;loadingPhoto=true;controls();message('Loading photo…');
  try {
    let data=await asData(file.type===type?file:new Blob([file],{type}));const raw=new Image();raw.src=data;await raw.decode();const max=4096,scale=Math.min(1,max/Math.max(raw.naturalWidth,raw.naturalHeight));if(scale<1){const resized=document.createElement('canvas');resized.width=Math.round(raw.naturalWidth*scale);resized.height=Math.round(raw.naturalHeight*scale);resized.getContext('2d').drawImage(raw,0,0,resized.width,resized.height);data=resized.toDataURL('image/jpeg',.94);}const loaded=await readImage(data);
    if(generation!==photoLoad)return;
    imageUrl=data;image=loaded;handles=undefined;fit();resetHandles();alignmentMessage();
  }catch(e){if(generation===photoLoad)throw e;}
  finally{if(generation===photoLoad){loadingPhoto=false;controls();}}
}
$('photo').onchange=guard(async()=>{
  const file=$('photo').files[0];$('photo').value='';await loadPhoto(file);
});
const photoDropzone=$('photo-dropzone');let dropDepth=0;
const hasFiles=e=>Array.from(e.dataTransfer?.types||[]).includes('Files');
const clearDrop=()=>{dropDepth=0;photoDropzone.classList.remove('drop-active');};
photoDropzone.addEventListener('dragenter',e=>{
  e.preventDefault();e.stopPropagation();if(hasFiles(e)){dropDepth++;if(!busy)photoDropzone.classList.add('drop-active');}
});
photoDropzone.addEventListener('dragover',e=>{e.preventDefault();e.stopPropagation();if(e.dataTransfer)e.dataTransfer.dropEffect=hasFiles(e)&&!busy?'copy':'none';});
photoDropzone.addEventListener('dragleave',e=>{e.stopPropagation();if(--dropDepth<=0)clearDrop();});
photoDropzone.addEventListener('drop',guard(async e=>{
  e.preventDefault();e.stopPropagation();clearDrop();
  const files=Array.from(e.dataTransfer?.files||[]);
  if(files.length!==1)throw Error('Drop one JPEG, PNG, or WebP photo at a time.');
  await loadPhoto(files[0]);
}));
// Missing the image area must not navigate away from unsaved work.
window.addEventListener('dragover',e=>{if(hasFiles(e))e.preventDefault();});
window.addEventListener('drop',e=>{if(hasFiles(e)){e.preventDefault();clearDrop();message('Drop the photo onto the image alignment view.',true);}});
window.addEventListener('dragend',clearDrop);
const point=e=>{const r=canvas.getBoundingClientRect();return [(e.clientX-r.left)*canvas.width/r.width,(e.clientY-r.top)*canvas.height/r.height];};
const pointers=new Map();let pinch;
canvas.onpointerdown=e=>{
  if(!image||busy)return;pointers.set(e.pointerId,[e.clientX,e.clientY]);if(pointers.size===2){const pts=[...pointers.values()];pinch={distance:Math.hypot(pts[0][0]-pts[1][0],pts[0][1]-pts[1][1]),view:{...view},center:point({clientX:(pts[0][0]+pts[1][0])/2,clientY:(pts[0][1]+pts[1][1])/2})};drag=null;canvas.setPointerCapture(e.pointerId);return;}
  if(!image||busy)return;const p=point(e),index=selectionHandles().findIndex(q=>Math.hypot(q[0]*view.scale+view.x-p[0],q[1]*view.scale+view.y-p[1])<Math.max(20,24*canvas.width/canvas.clientWidth));
  if(index>=0)$('handle').value=index;drag={index,point:p,view:{...view}};canvas.setPointerCapture(e.pointerId);draw();
};
canvas.onpointermove=e=>{
  if(busy)return;
  if(pointers.has(e.pointerId))pointers.set(e.pointerId,[e.clientX,e.clientY]);if(pinch&&pointers.size===2){const pts=[...pointers.values()],p=point({clientX:(pts[0][0]+pts[1][0])/2,clientY:(pts[0][1]+pts[1][1])/2}),scale=Math.max(.02,Math.min(15,pinch.view.scale*Math.hypot(pts[0][0]-pts[1][0],pts[0][1]-pts[1][1])/Math.max(1,pinch.distance)));setPhotoView({scale,x:p[0]-(pinch.center[0]-pinch.view.x)*scale/pinch.view.scale,y:p[1]-(pinch.center[1]-pinch.view.y)*scale/pinch.view.scale});draw();return;}
  if(!drag)return;const p=point(e);
  if(drag.index<0)setPhotoView({...drag.view,x:drag.view.x+p[0]-drag.point[0],y:drag.view.y+p[1]-drag.point[1]});
  else {
    const next=selectionHandles();next[drag.index]=[(p[0]-view.x)/view.scale,(p[1]-view.y)/view.scale];
    try{setSelectionHandles(next);}catch(e){message(e.message,true);}
  }draw();
};
canvas.onpointerup=canvas.onpointercancel=e=>{pointers.delete(e.pointerId);pinch=null;drag=null;};
canvas.addEventListener('wheel',e=>{if(!image||busy)return;e.preventDefault();const p=point(e),scale=Math.max(.02,Math.min(15,view.scale*Math.exp(-e.deltaY*.001)));setPhotoView({scale,x:p[0]-(p[0]-view.x)*scale/view.scale,y:p[1]-(p[1]-view.y)*scale/view.scale});draw();},{passive:false});
$('handle').onchange=draw;
for(const key of ['handle-x','handle-y'])$(key).onchange=guard(()=>{
  if(!handles||busy)return;const next=selectionHandles();if(!next.length)return;next[+$('handle').value]=[+$('handle-x').value,+$('handle-y').value];setSelectionHandles(next);draw();controls();
});
$('provenance').oninput=()=>{dirty=true;controls();};
$('fit').onclick=fit;$('reset-alignment').onclick=resetHandles;$('reset-view').onclick=()=>house&&resetView();
$('download-glb').onclick=guard(async()=>{
  if($('download-glb').disabled)return;
  busy=true;controls();message('GLB mit Geometrie, UVs und Textur wird erstellt …');
  try {
    const photo=resetTextures?undefined:workingTexture||savedTexture?.data;
    const flattened=photo?await flattenAtlas(house,photo,colors):undefined;
    const texture=flattened?await new Promise(resolve=>flattened.toBlob(resolve,'image/png')):undefined;
    const name=`house-${source.buildingId||id}`;
    const bytes=houseGlb(house,texture?new Uint8Array(await texture.arrayBuffer()):undefined,texture?.type,{name,source,colors});
    const url=URL.createObjectURL(new Blob([bytes],{type:'model/gltf-binary'})),link=document.createElement('a');
    link.href=url;link.download=`${name}.glb`;document.body.append(link);link.click();link.remove();
    setTimeout(()=>URL.revokeObjectURL(url),60000);
    message('GLB heruntergeladen · Enthält die aktuelle Textur einschliesslich mit Set gesetzter Flächen.');
  }finally{busy=false;controls();}
});
$('set').onclick=guard(async()=>{
  if($('set').disabled)return;
  busy=true;controls();message('Fläche wird gesetzt …');
  await new Promise(resolve=>requestAnimationFrame(()=>setTimeout(resolve,0)));
  try{
    if(!hasHouseUvs(house)){
      const old=house,oldFaces=new Map(old.faces.map(f=>[f.id,f]));
      const selection=[...selectedFaces].map(id=>faceSignature(old,oldFaces.get(id)));
      const selected=faceId&&faceSignature(old,face());
      const prepared=await prepareLayout({source,triangles:await geometryFor(source)});house=prepared.house;
      const nextFaces=new Map(house.faces.map(f=>[faceSignature(house,f),f.id]));
      selectedFaces.clear();for(const signature of selection)if(nextFaces.has(signature))selectedFaces.add(nextFaces.get(signature));
      faceId=house.faces.find(f=>faceSignature(house,f)===selected)?.id||[...selectedFaces][0];
      populateFaces();outline();views.selectFaces([...selectedFaces]);
    }
    const edits=projectedEdits(house,views.projection,handles,imageUrl,2048,selectedFaces);
    if(!Object.keys(edits).length)throw Error('Eine zum Foto gerichtete Fläche auswählen.');
    const baked=await bakeAtlas(house,edits,undefined,(resetTextures?undefined:workingTexture||savedTexture?.data));
    rememberTexture(textureSnapshot());workingTexture=baked;resetTextures=false;for(const id of Object.keys(edits)){stagedFaces.add(id);clearedFaces.delete(id);}dirty=true;
    await views.preview(house,baked.toDataURL('image/png'));
    message(`${Object.keys(edits).length} Flächen gesetzt · Weitere Flächen wählen oder mit Speichern abschliessen.`);
  }finally{busy=false;controls();}
});
$('save').onclick=guard(async()=>{
  if($('save').disabled)return;busy=true;controls();message('4K-Textur wird gespeichert …');await new Promise(resolve=>requestAnimationFrame(()=>setTimeout(resolve,0)));
  try {
    const data={source,colors,baseRevision:record?.latest||baseline};
    if(resetTextures)data.resetTextures=true;
    else if(workingTexture)Object.assign(data,{house:compactHouse(house),faces:[...new Set([...stagedFaces,...clearedFaces])],clearedFaces:[...clearedFaces],atlas:workingTexture.toDataURL('image/png'),provenance:$('provenance').value});
    record=await request(`/${id}/save`,data);
    dirty=false;location.assign($('back-to-flytastic').href);
  }finally{busy=false;controls();}
});
async function publish(revision) {
  if(busy)return;busy=true;controls();try{record=await request(`/${id}/publish`,{revision,baseRevision:record.latest});controls();message('Textur freigegeben.');await refreshReviews();}finally{busy=false;controls();}
}
$('publish').onclick=guard(()=>publish(record.revision));
$('upgrade-uvs').onclick=guard(async()=>{
  if(busy||!record||record.slot!=='draft')return;
  busy=true;controls();message('Optimizing texture space and transferring the saved texture…');
  try {
    const selected=face()&&faceSignature(house,face()),prepared=await prepareLayout({source,triangles:await geometryFor(source),upgrade:true,baseRevision:record.latest});
    const atlasImage=await readImage(record.atlas),scale=atlasImage.width/house.size;
    const existing=Object.fromEntries(house.faces.map(f=>[f.id,{image:record.atlas,handles:frameCorners(f).map(p=>faceToAtlas(f,p).map(v=>v*scale))}]));
    const next=prepared.house,edits=remapFaceEdits(house,next,existing),baked=await bakeAtlas(next,edits);
    record=await request(`/${id}/layout`,{house:compactHouse(next),baseRevision:record.latest,atlas:baked.toDataURL('image/png')});
    house=record.house||prepareHouse(await geometryFor(record.source||source),undefined,{pack:false});faceId=house.faces.find(f=>faceSignature(house,f)===selected)?.id||house.faces[0].id;populateFaces();
  }finally{busy=false;controls();}
  await selectFace(faceId,true);await updateSavedTexture();message('Optimized draft saved. Existing texture transferred to the new layout.');
});
$('reload').onclick=guard(async()=>{
  if(!house){await boot();return;}
  const next=await request(`/${id}`);if(!next)throw Error('Diese Textur wurde entfernt. Bitte die Ansicht schliessen und das Haus erneut auswählen.');record=next;house=next.house||prepareHouse(await geometryFor(next.source||source),undefined,{pack:false});populateFaces();if(!face())faceId=house.faces[0].id;await selectFace(faceId,true);await updateSavedTexture();controls();
});
$('owner-access').onsubmit=guard(async e=>{
  e.preventDefault();const result=await request('/owner/login',{key:$('owner-key').value});user=result.user;$('owner-key').value='';controls();await refreshReviews();message('Prüfansicht entsperrt. Entwurf vor der Freigabe ansehen.');
});
$('logout').onclick=guard(async()=>{await request('/logout',{});user=null;controls();$('reviews').replaceChildren();message('Owner controls locked. You can continue contributing.');});
async function refreshReviews() {
  if(!user)return;const pending=await request('/reviews');$('reviews').replaceChildren();
  for(const item of pending){const li=document.createElement('li'),link=document.createElement('a');link.href=`/house-editor.html?id=${item.id}&review=1`;link.textContent=`Entwurf ${item.latest} · ${item.finalized?'Änderungen':'noch nicht freigegeben'} · ${new Date(item.date).toLocaleString()}`;li.append(link);$('reviews').append(li);}
  $('review-count').textContent=`${pending.length} ${pending.length===1?'Haus wartet':'Häuser warten'} auf Prüfung`;
}
$('reviews-load').onclick=guard(refreshReviews);
$('history-load').onclick=guard(async()=>{
  const history=await request(`/${id}/history`);$('history').replaceChildren();
  for(const r of history.revisions){const li=document.createElement('li');li.textContent=`${r.slot==='draft'?'Draft':history.finalized?'Finalized':'Provisional'} · revision ${r.revision} · ${new Date(r.date).toLocaleString()}`;
    const inspect=document.createElement('button');inspect.textContent='Review';inspect.onclick=guard(async()=>{
      record=await request(`/${id}?slot=${r.slot}`);house=record.house||prepareHouse(await geometryFor(record.source||source),undefined,{pack:false});populateFaces();if(!face())faceId=house.faces[0].id;await selectFace(faceId,true);await updateSavedTexture();message(r.slot==='draft'?'Reviewing the current draft.':'Reviewing the rendered texture. Reload draft to make changes.');
    });li.append(inspect);
    $('history').append(li);
  }
});
function pickAt(position){const ray=viewer.camera.getPickRay(position);return ray&&pickFace(house,sub([ray.origin.x,ray.origin.y,ray.origin.z],house.origin),[ray.direction.x,ray.direction.y,ray.direction.z]);}
const picker=new C.ScreenSpaceEventHandler(viewer.canvas);
const pickSelection=guard(async e=>{
  if(!house||busy||loadingPhoto)return;const selected=pickAt(e.position);
  if(!selected)return;
  if(selectedFaces.has(selected)){selectedFaces.delete(selected);refreshSelection();}
  else await selectFace(selected);
});
picker.setInputAction(pickSelection,C.ScreenSpaceEventType.LEFT_CLICK);
const brushRing=document.createElement('div');brushRing.id='selection-brush';brushRing.hidden=true;brushRing.setAttribute('aria-hidden','true');
brushRing.style.width=brushRing.style.height=`${SELECTION_BRUSH_RADIUS*2}px`;document.querySelector('.building').append(brushRing);
let brushPointer;
function showBrushRing(show) {
  if(!brushPointer){brushRing.hidden=true;return;}
  const rect=viewer.canvas.getBoundingClientRect(),x=brushPointer[0]-rect.left,y=brushPointer[1]-rect.top;
  brushRing.hidden=!show||!house||busy||loadingPhoto||x<0||y<0||x>=rect.width||y>=rect.height;
  brushRing.style.left=`${x}px`;brushRing.style.top=`${y}px`;
  brushRing.dataset.operation=selectionBrush?.select===false?'deselect':'select';
}
function paintSelection(position) {
  const rect=viewer.canvas.getBoundingClientRect(),last=selectionBrush.last||position;
  const local=p=>[p[0]-rect.left,p[1]-rect.top],hit=selectionBrush.index.query(local(last),local(position));let changed=false;
  if(selectionBrush.select===undefined&&hit.firstFace!==undefined)selectionBrush.select=!selectedFaces.has(hit.firstFace);
  for(const id of hit.faces) {
    if(selectionBrush.seen.has(id))continue;selectionBrush.seen.add(id);
    if(selectionBrush.select){selectedFaces.add(id);faceId=id;}else selectedFaces.delete(id);
    changed=true;
  }
  selectionBrush.last=position;if(changed)refreshSelection();showBrushRing(true);
}
function startSelectionBrush(e) {
  if(!e.shiftKey||e.button!==0||!house||!views.projection?.screenFrame||busy||loadingPhoto)return;
  e.preventDefault();e.stopImmediatePropagation();
  const rect=viewer.canvas.getBoundingClientRect();brushPointer=[e.clientX,e.clientY];
  selectionBrush={pointerId:e.pointerId,seen:new Set(),index:createFaceSelectionBrush(house,views.projection,{width:rect.width,height:rect.height})};
  viewer.canvas.setPointerCapture(e.pointerId);controls();paintSelection([e.clientX,e.clientY]);
}
function moveSelectionBrush(e) {
  brushPointer=[e.clientX,e.clientY];showBrushRing(e.shiftKey||Boolean(selectionBrush));
  if(selectionBrush?.pointerId!==e.pointerId)return;
  e.preventDefault();e.stopImmediatePropagation();paintSelection([e.clientX,e.clientY]);
}
function finishSelectionBrush(e) {
  if(e.type==='blur')showBrushRing(false);
  if(!selectionBrush||(e.pointerId!==undefined&&e.pointerId!==selectionBrush.pointerId))return;
  if(e.pointerId!==undefined){e.preventDefault();e.stopImmediatePropagation();}
  const {pointerId}=selectionBrush;selectionBrush=undefined;
  if(viewer.canvas.hasPointerCapture(pointerId))viewer.canvas.releasePointerCapture(pointerId);
  controls();showBrushRing(e.shiftKey&&e.type!=='blur');
}
const brushKey=e=>{if(e.key==='Shift')showBrushRing(e.type==='keydown'||Boolean(selectionBrush));};
const brushLeave=()=>{if(!selectionBrush){brushPointer=undefined;showBrushRing(false);}};
viewer.canvas.addEventListener('pointerdown',startSelectionBrush,true);
viewer.canvas.addEventListener('pointermove',moveSelectionBrush,true);
viewer.canvas.addEventListener('pointerleave',brushLeave);
for(const type of ['pointerup','pointercancel','lostpointercapture'])viewer.canvas.addEventListener(type,finishSelectionBrush,true);
window.addEventListener('blur',finishSelectionBrush);
window.addEventListener('keydown',brushKey);window.addEventListener('keyup',brushKey);
window.addEventListener('pagehide',()=>{window.removeEventListener('blur',finishSelectionBrush);window.removeEventListener('keydown',brushKey);window.removeEventListener('keyup',brushKey);});
function populateFaces() {
  $('faces').replaceChildren();
  for(const f of house.faces){const o=document.createElement('option');o.value=f.id;o.textContent=`${f.id} · ${f.width.toFixed(1)} × ${f.height.toFixed(1)} m`;$('faces').append(o);}
  $('building-info').textContent=`${house.faces.length} faces · ${house.optimization?`${Math.round(house.optimization.coverage*100)}% texture coverage`:house.version>=2?'upright UVs':'legacy UVs'}`;
}
async function prepareLayout(data) {
  if(preparationMode==='browser') {
    const cached=await request('/prepare',{source:data.source,upgrade:data.upgrade,baseRevision:data.baseRevision});
    if(!cached.requiresPreparation)return cached;
    message('Preparing the texture layout…');
    const layout=await new Promise((resolve,reject)=>{
      const worker=new Worker('/house-prepare-worker.js',{type:'module'});
      const timer=setTimeout(()=>finish(Error('Texture layout preparation timed out. Please try again.')),90000);
      function finish(error,house){clearTimeout(timer);worker.terminate();error?reject(error):resolve(house);}
      worker.onmessage=({data})=>{if(data.stage)message(data.stage+'…');else finish(data.error?Error(data.error):null,data.house);};
      worker.onerror=event=>finish(Error(event.message||'Texture layout preparation failed.'));
      worker.postMessage({triangles:data.triangles});
    });
    return request('/prepare',{...data,house:layout});
  }
  let finished=false;
  message('Preparing a high-quality texture layout. This runs once for each house…');
  const poll=setInterval(async()=>{try{const status=await request(`/preparation/${id}`);if(!finished&&status.stage)message(status.stage+'…');}catch{}},600);
  try{return await request('/prepare',data);}finally{finished=true;clearInterval(poll);}
}
async function boot() {
  ({user,preparation:preparationMode}=await request('/session'));controls();
  const query=new URLSearchParams(location.search);if(query.has('review'))$('review-dialog').showModal();if(query.has('review')&&!query.has('id')){message('Haus aus der Prüfliste auswählen.');if(user)await refreshReviews();return;}
  if(query.has('id')){id=query.get('id');record=await request(`/${id}`);if(!record)throw Error('No saved texture found.');source=record.source;house=record.house||prepareHouse(await geometryFor(record.source||source),undefined,{pack:false});}
  else {
    const isDemo=query.has('demo');
    const selected=isDemo?{tile:{url:'https://3d.geo.admin.ch/ch.swisstopo.swissbuildings3d.3d/v1/20260520/demo.b3dm',frame:[1,0,0,0,0,1,0,0,0,0,1,0,0,0,0,1],upAxis:'Z'},part:0,feature:0}:JSON.parse(decodeURIComponent(location.hash.slice(1)));
    ({view:launchView,...source}=selected);
    let extracted;
    if(!isDemo){message('Loading the source building from swisstopo…');extracted=await extractBuilding(source);source=extracted.source;}
    geometryKey=sourceKey(source);geometryPromise=Promise.resolve(isDemo?demoTriangles(C):extracted.triangles);
    id=Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',new TextEncoder().encode(sourceKey(source)))),v=>v.toString(16).padStart(2,'0')).join('');
    record=await request(`/${id}`);
    if(record)house=record.house||prepareHouse(await geometryFor(record.source||source),undefined,{pack:false});
    else house=prepareHouse(await geometryFor(source),undefined,{pack:false});
    if(isDemo)document.querySelector('header strong').textContent='House texture workshop · demo house';
  }
  if(!record)baseline=(await request(`/${id}?baseline=1`))?.latest||0;
  populateFaces();views.start(house,source,id,launchView);
  outline();
  const largest=[...(views.projection?facingFaces(house,views.projection):house.faces)].sort((a,b)=>b.width*b.height-a.width*a.height)[0]||house.faces[0];
  const clicked=pickAt(new C.Cartesian2(viewer.canvas.clientWidth/2,viewer.canvas.clientHeight/2));
  await selectFace(clicked||largest.id,true);busy=true;controls();
  try{await updateSavedTexture();resetView();}finally{busy=false;controls();}
  window.houseWorkshop={get state(){return {id,house,record,colors:{...colors},resetTextures,faceId,selectedFaces:[...selectedFaces],handles,selectionHandles:selectionHandles(),user,dirty,openingTexture,workingTexture,stagedFaces:[...stagedFaces],view:{...view},views:views.state};},selectFace,preview:updateSavedTexture,viewer,landscape:views.landscape};
  if(user){await refreshReviews();$('selected-face').style.pointerEvents='auto';$('selected-face').style.cursor='pointer';}
}
const reviewPoll=setInterval(()=>{if(user&&!busy&&!document.hidden)refreshReviews().catch(()=>{});},30000);
window.addEventListener('pagehide',()=>{clearInterval(reviewPoll);photoLoad++;previewVersion++;picker.destroy();views.dispose();viewer.destroy();});
$('back-to-flytastic').addEventListener('click',guard(async e=>{
  e.preventDefault();if(busy)return;busy=true;controls();
  photoLoad++;loadingPhoto=false;workingTexture=undefined;stagedFaces.clear();dirty=false;
  try{if(house&&openingTexture)await views.preview(house,openingTexture);}finally{location.assign($('back-to-flytastic').href);}
}));
$('camera').onclick=()=>{if(!busy)$('camera-photo').click();};$('file').onclick=()=>{if(!busy)$('photo').click();};
$('camera-photo').onchange=guard(async()=>{const file=$('camera-photo').files[0];$('camera-photo').value='';await loadPhoto(file);});
$('selected-face').onclick=()=>$('review-dialog').showModal();
$('review-close').onclick=()=>{if(!house)location.href='/?model=swisstopo&detail=1';else $('review-dialog').close();};
async function inspect(slot) {
  if(!id||busy)return;busy=true;controls();
  try {
    const next=await request(`/${id}?slot=${slot}`);if(!next)throw Error('Diese Textur wurde entfernt.');
    record=next;house=record.house||prepareHouse(await geometryFor(record.source||source),undefined,{pack:false});populateFaces();if(!face())faceId=house.faces[0].id;
    // Clear the photo before comparing saved textures; no staged alignment is applied.
    photoLoad++;loadingPhoto=false;image=imageUrl=handles=undefined;workingTexture=undefined;stagedFaces.clear();clearTextureHistory();resetTextures=false;openingTexture=undefined;dirty=false;
    selectedFaces.clear();if(faceId)selectedFaces.add(faceId);
    outline();views.selectFaces([...selectedFaces]);draw();await updateSavedTexture();$('review-dialog').close();
  }finally{busy=false;controls();}
}
$('inspect-draft').onclick=guard(()=>inspect('draft'));$('inspect-approved').onclick=guard(()=>inspect('rendered'));
$('discard').onclick=guard(async()=>{
  if(!record||busy)return;busy=true;controls();
  try {
    const result=await request(`/${id}/discard`,{revision:record.revision,baseRevision:record.latest});
    if(result.removed){location.href='/house-editor.html?review=1';return;}
    record=result;house=record.house||prepareHouse(await geometryFor(record.source||source),undefined,{pack:false});populateFaces();if(!face())faceId=house.faces[0].id;
  }finally{busy=false;controls();}
  await selectFace(faceId,true);await updateSavedTexture();await refreshReviews();
  message('Änderungen verworfen · Die freigegebene Textur ist wieder sichtbar.');
});
// Owner review stays outside the contribution toolbar.
window.addEventListener('keydown',e=>{if(e.key==='Escape'&&!$('review-dialog').open&&!$('autocomplete').open)$('back-to-flytastic').click();});
const canvasResize=new ResizeObserver(()=>{
  const r=canvas.getBoundingClientRect();if(!r.width||!r.height)return;
  const w=Math.round(r.width*devicePixelRatio),h=Math.round(r.height*devicePixelRatio);
  if(canvas.width!==w||canvas.height!==h){
    const scale=devicePixelRatio/canvasDpr;
    view={scale:view.scale*scale,x:w/2+(view.x-canvas.width/2)*scale,y:h/2+(view.y-canvas.height/2)*scale};
    canvasDpr=devicePixelRatio;canvas.width=w;canvas.height=h;draw();
  }
});canvasResize.observe(canvas);
window.addEventListener('pagehide',()=>canvasResize.disconnect());
window.addEventListener('pageshow',e=>{if(e.persisted)location.reload();});
guard(boot)();
