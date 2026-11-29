import {frameCorners,homography,project,pickFace,loadHouseModel,sub,remapFaceEdits,faceToAtlas,faceSignature,faceBoundaryEdges} from './house-geometry.js';
import {bakeAtlas,readImage} from './house-atlas.js';
import {createHouseViews} from './house-views.js';
import {sourceKey} from './house-source.js';
import {compactHouse,expandHouse} from './house-layout.js';
import {extractBuilding,demoTriangles} from './house-building.js';

const $=id=>document.getElementById(id),C=window.Cesium,canvas=$('alignment'),ctx=canvas.getContext('2d');
const api='/api/house-textures';
let source,id,house,record,user,faceId,image,imageUrl,handles,model,dirty=false,busy=false,previewVersion=0;
let view={scale:1,x:0,y:0},drag;
let launchView;
let photoLoad=0,loadingPhoto=false;
let photoSession=0,selectionVersion=0;const workingAlignments=new Map();
let geometryKey,geometryPromise;
function geometryFor(selected) {
  const key=sourceKey(selected);
  if(key!==geometryKey){geometryKey=key;geometryPromise=extractBuilding(selected).then(r=>r.triangles);}
  return geometryPromise;
}
const face=()=>house?.faces.find(f=>f.id===faceId);
const message=(text,error=false)=>{$('status').textContent=text;$('status').dataset.error=error;};
async function request(route='',data,method='POST') {
  const response=await fetch(api+route,data===undefined?{}:{method,headers:{'Content-Type':'application/json'},body:JSON.stringify(data)});
  const result=await response.json();if(!response.ok)throw Error(result.error||'Request failed.');
  if(result?.house?.compact)result.house=expandHouse(result.house,await geometryFor(result.source||source));return result;
}
const guard=fn=>async(...args)=>{try{await fn(...args);}catch(e){message(e.message,true);}};
const asData=blob=>new Promise((resolve,reject)=>{const r=new FileReader();r.onload=()=>resolve(r.result);r.onerror=()=>reject(Error('Could not read image.'));r.readAsDataURL(blob);});
function controls() {
  $('save').disabled=!house||!image||busy||loadingPhoto||Boolean(record&&(record.slot!=='draft'||record.revision!==record.latest));
  $('publish').disabled=!user||!record||!record.pendingReview||record.slot!=='draft'||busy;
  $('faces').disabled=busy;
  $('publish').textContent='Finalize draft';
  $('identity').textContent=user?'Hosting owner':'Everyone can contribute';
  $('revision').textContent=record?`${record.slot==='rendered'?'Rendered':'Draft'} ${record.revision} · ${record.finalized?'finalized':'provisional'}${record.pendingReview?' · awaiting review':''}`:'Not saved';
  $('logout').hidden=!user;
  $('upgrade-uvs').hidden=!house||house.version>=3;
  $('upgrade-uvs').disabled=!record||busy||record.slot!=='draft'||record.revision!==record.latest;
  $('owner-access').hidden=Boolean(user);$('owner-review').hidden=!user;
}
const viewer=new C.Viewer('building-view',{globe:false,baseLayer:false,baseLayerPicker:false,geocoder:false,homeButton:false,sceneModePicker:false,navigationHelpButton:false,animation:false,timeline:false,fullscreenButton:false,infoBox:false,selectionIndicator:false,skyBox:false,skyAtmosphere:false});
viewer.scene.backgroundColor=C.Color.fromCssColorString('#223b44');viewer.scene.screenSpaceCameraController.minimumZoomDistance=1;
viewer.scene.renderError.addEventListener((scene,error)=>message(`3D preview: ${error.message}`,true));
const views=createHouseViews(C,viewer);
views.landscape.scene.renderError.addEventListener((scene,error)=>message(`Landscape preview: ${error.message}`,true));
function resetView(){views.reset();}
function outline() {
  views.outline(face(),house);
}
async function updateSavedTexture() {
  if(!house)return;
  const version=++previewVersion,currentHouse=house;
  const texture=record?.atlas||(await bakeAtlas(currentHouse,{})).toDataURL('image/jpeg',.92);if(version!==previewVersion)return;
  const [nextModel]=await Promise.all([loadHouseModel(C,viewer,currentHouse,texture),views.preview(currentHouse,texture)]);
  if(version!==previewVersion){viewer.scene.primitives.remove(nextModel);return;}
  if(model)viewer.scene.primitives.remove(model);model=nextModel;$('atlas-preview').src=texture;
}
function fit() {
  if(!image)return;const scale=Math.min((canvas.width-100)/image.width,(canvas.height-100)/image.height);
  view={scale,x:(canvas.width-image.width*scale)/2,y:(canvas.height-image.height*scale)/2};draw();
}
function syncHandle() {
  const p=handles?.[+$('handle').value];$('handle-x').value=p?Math.round(p[0]):'';$('handle-y').value=p?Math.round(p[1]):'';
}
function draw() {
  $('photo-dropzone').classList.toggle('has-photo',Boolean(image));
  ctx.clearRect(0,0,canvas.width,canvas.height);if(!image){syncHandle();return;}
  ctx.save();ctx.translate(view.x,view.y);ctx.scale(view.scale,view.scale);ctx.drawImage(image,0,0);
  if(handles) {
    try {
      const h=homography(frameCorners(face()),handles);ctx.strokeStyle='#ffe16b';ctx.lineWidth=2/view.scale;ctx.beginPath();
      for(const edge of faceBoundaryEdges(house,face())){const [a,b]=edge.points.map(p=>project(h,p));ctx.moveTo(...a);ctx.lineTo(...b);}ctx.stroke();
      ctx.beginPath();handles.forEach((p,i)=>ctx[i?'lineTo':'moveTo'](...p));ctx.closePath();ctx.strokeStyle='#ffffff88';ctx.setLineDash([6/view.scale,6/view.scale]);ctx.stroke();ctx.setLineDash([]);
    }catch{}
    handles.forEach((p,i)=>{ctx.beginPath();ctx.arc(...p,10/view.scale,0,Math.PI*2);ctx.fillStyle=i===+$('handle').value?'#fff':'#e4b34f';ctx.fill();ctx.strokeStyle='#112c38';ctx.stroke();ctx.font=`bold ${12/view.scale}px system-ui`;ctx.textAlign='center';ctx.textBaseline='middle';ctx.fillStyle='#102b38';ctx.fillText(i+1,...p);});
  }ctx.restore();syncHandle();
}
function resetHandles() {
  if(!image)return;handles=[[image.width*.12,image.height*.12],[image.width*.88,image.height*.12],[image.width*.88,image.height*.88],[image.width*.12,image.height*.88]];
  dirty=true;draw();controls();
}
function rememberAlignment() {
  if(image&&handles&&faceId)workingAlignments.set(faceId,{photoSession,handles:structuredClone(handles),view:{...view},provenance:$('provenance').value,dirty});
}
async function selectFace(selected,reset=false) {
  if(busy)return;
  if(reset){workingAlignments.clear();photoLoad++;photoSession++;loadingPhoto=false;image=imageUrl=handles=undefined;$('provenance').value='';}
  else rememberAlignment();
  const selection=++selectionVersion;faceId=selected;$('faces').value=selected;$('photo').value='';outline();
  const working=workingAlignments.get(selected);
  if(image) {
    if(working?.photoSession===photoSession){handles=structuredClone(working.handles);view={...working.view};$('provenance').value=working.provenance;dirty=working.dirty;}
    else dirty=true;
  }else dirty=false;
  draw();controls();
  message(image?'Adjust this face freely. Save applies only this face to the house texture.':'Choose or drop a photo, select a face, and adjust its alignment. The texture changes only when you save.');
}
$('faces').onchange=guard(()=>selectFace($('faces').value));
async function loadPhoto(file) {
  if(!file)return;
  if(busy)throw Error('Wait for the current save to finish before loading another photo.');
  if(!house||!face())throw Error('Wait for the building to load, then choose a face.');
  const formats={jpg:'image/jpeg',jpeg:'image/jpeg',png:'image/png',webp:'image/webp'};
  const type=file.type==='image/jpg'?'image/jpeg':file.type||formats[file.name.split('.').pop().toLowerCase()];
  if(!Object.values(formats).includes(type))throw Error('Choose a JPEG, PNG, or WebP photo.');
  if(file.size>10*1024*1024)throw Error('Photo must be under 10 MiB.');
  const generation=++photoLoad;loadingPhoto=true;controls();message('Loading photo…');
  try {
    const data=await asData(file.type===type?file:new Blob([file],{type})),loaded=await readImage(data);
    if(generation!==photoLoad)return;
    photoSession++;imageUrl=data;image=loaded;fit();resetHandles();message('Select a face and adjust the handles freely. Save applies the photo to that face.');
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
canvas.onpointerdown=e=>{
  if(!image||busy)return;const p=point(e),index=handles.findIndex(q=>Math.hypot(q[0]*view.scale+view.x-p[0],q[1]*view.scale+view.y-p[1])<20);
  if(index>=0)$('handle').value=index;drag={index,point:p,view:{...view}};canvas.setPointerCapture(e.pointerId);draw();
};
canvas.onpointermove=e=>{
  if(!drag)return;const p=point(e);
  if(drag.index<0){view.x=drag.view.x+p[0]-drag.point[0];view.y=drag.view.y+p[1]-drag.point[1];}
  else {
    const next=handles.map(q=>[...q]);next[drag.index]=[(p[0]-view.x)/view.scale,(p[1]-view.y)/view.scale];
    try{homography(frameCorners(face()),next);handles=next;dirty=true;controls();}catch(e){message(e.message,true);}
  }draw();
};
canvas.onpointerup=canvas.onpointercancel=()=>{drag=null;};
canvas.addEventListener('wheel',e=>{if(!image)return;e.preventDefault();const p=point(e),scale=Math.max(.02,Math.min(15,view.scale*Math.exp(-e.deltaY*.001)));view.x=p[0]-(p[0]-view.x)*scale/view.scale;view.y=p[1]-(p[1]-view.y)*scale/view.scale;view.scale=scale;draw();},{passive:false});
$('handle').onchange=draw;
for(const key of ['handle-x','handle-y'])$(key).onchange=guard(()=>{
  if(!handles||busy)return;const next=structuredClone(handles);next[+$('handle').value]=[+$('handle-x').value,+$('handle-y').value];homography(frameCorners(face()),next);handles=next;dirty=true;draw();controls();
});
$('provenance').oninput=()=>{dirty=true;controls();};
$('fit').onclick=fit;$('reset-alignment').onclick=resetHandles;$('reset-view').onclick=()=>house&&resetView();
$('save').onclick=guard(async()=>{
  if(busy||loadingPhoto||!image)return;if(record&&(record.slot!=='draft'||record.revision!==record.latest))throw Error('Reload the draft before editing.');busy=true;controls();message('Baking and saving the 4K draft texture…');
  try {
    const baked=await bakeAtlas(house,{[faceId]:{image:imageUrl,handles}},undefined,record?.atlas);
    record=await request(`/${id}/save`,{source,house:compactHouse(house),face:faceId,atlas:baked.toDataURL('image/jpeg',.92),baseRevision:record?.latest||0,provenance:$('provenance').value});
    dirty=false;rememberAlignment();await updateSavedTexture();history.replaceState(null,'',`/house-editor.html?id=${id}`);
    message(record.finalized?'Draft saved for owner review. Flytastic keeps the finalized texture.':'Draft saved and shown provisionally in Flytastic, awaiting owner review.');
    if(user)refreshReviews().catch(()=>{});
  }finally{busy=false;controls();}
});
async function publish(revision) {
  if(busy)return;busy=true;controls();try{record=await request(`/${id}/publish`,{revision,baseRevision:record.latest});controls();message('Draft finalized. Flytastic will render this texture.');await refreshReviews();}finally{busy=false;controls();}
}
$('publish').onclick=guard(()=>publish(record.revision));
$('upgrade-uvs').onclick=guard(async()=>{
  if(busy||!record||record.revision!==record.latest)return;
  busy=true;controls();message('Optimizing texture space and transferring the saved texture…');
  try {
    const selected=faceSignature(house,face()),prepared=await prepareLayout({source,triangles:await geometryFor(source),upgrade:true,baseRevision:record.latest});
    const atlasImage=await readImage(record.atlas),scale=atlasImage.width/house.size;
    const existing=Object.fromEntries(house.faces.map(f=>[f.id,{image:record.atlas,handles:frameCorners(f).map(p=>faceToAtlas(f,p).map(v=>v*scale))}]));
    const next=prepared.house,edits=remapFaceEdits(house,next,existing),baked=await bakeAtlas(next,edits);
    record=await request(`/${id}/layout`,{house:compactHouse(next),baseRevision:record.latest,atlas:baked.toDataURL('image/jpeg',.92)});
    house=record.house;faceId=house.faces.find(f=>faceSignature(house,f)===selected)?.id||house.faces[0].id;populateFaces();
  }finally{busy=false;controls();}
  await selectFace(faceId,true);await updateSavedTexture();message('Optimized draft saved. Existing texture transferred to the new layout.');
});
$('reload').onclick=guard(async()=>{
  if(!house){await boot();return;}
  const next=await request(`/${id}`);if(next){record=next;house=next.house;populateFaces();}await selectFace(faceId,true);await updateSavedTexture();
});
$('owner-access').onsubmit=guard(async e=>{
  e.preventDefault();const result=await request('/owner/login',{key:$('owner-key').value});user=result.user;$('owner-key').value='';controls();await refreshReviews();message('Owner controls unlocked. Review the draft before finalizing.');
});
$('logout').onclick=guard(async()=>{await request('/logout',{});user=null;controls();$('reviews').replaceChildren();message('Owner controls locked. You can continue contributing.');});
async function refreshReviews() {
  if(!user)return;const pending=await request('/reviews');$('reviews').replaceChildren();
  for(const item of pending){const li=document.createElement('li'),link=document.createElement('a');link.href=`/house-editor.html?id=${item.id}`;link.textContent=`Draft ${item.latest} · ${item.finalized?'new changes':'provisional'} · ${new Date(item.date).toLocaleString()}`;li.append(link);$('reviews').append(li);}
  $('review-count').textContent=`${pending.length} draft${pending.length===1?'':'s'} awaiting review`;
}
$('reviews-load').onclick=guard(refreshReviews);
$('history-load').onclick=guard(async()=>{
  const history=await request(`/${id}/history`);$('history').replaceChildren();
  for(const r of history.revisions){const li=document.createElement('li');li.textContent=`${r.slot==='draft'?'Draft':history.finalized?'Finalized':'Provisional'} · revision ${r.revision} · ${new Date(r.date).toLocaleString()}`;
    const inspect=document.createElement('button');inspect.textContent='Review';inspect.onclick=guard(async()=>{
      record=await request(`/${id}?slot=${r.slot}`);house=record.house;populateFaces();if(!face())faceId=house.faces[0].id;await selectFace(faceId,true);await updateSavedTexture();message(r.slot==='draft'?'Reviewing the current draft.':'Reviewing the rendered texture. Reload draft to make changes.');
    });li.append(inspect);
    $('history').append(li);
  }
});
const picker=new C.ScreenSpaceEventHandler(viewer.canvas);
picker.setInputAction(guard(async e=>{
  if(!house||busy)return;const ray=viewer.camera.getPickRay(e.position),selected=pickFace(house,sub([ray.origin.x,ray.origin.y,ray.origin.z],house.origin),[ray.direction.x,ray.direction.y,ray.direction.z]);
  if(selected&&selected!==faceId)await selectFace(selected);
}),C.ScreenSpaceEventType.LEFT_CLICK);
function populateFaces() {
  $('faces').replaceChildren();
  for(const f of house.faces){const o=document.createElement('option');o.value=f.id;o.textContent=`${f.id} · ${f.width.toFixed(1)} × ${f.height.toFixed(1)} m`;$('faces').append(o);}
  $('building-info').textContent=`${house.faces.length} faces · ${house.optimization?`${Math.round(house.optimization.coverage*100)}% texture coverage`:house.version>=2?'upright UVs':'legacy UVs'}`;
}
async function prepareLayout(data) {
  let finished=false;
  message('Preparing a high-quality texture layout. This runs once for each house…');
  const poll=setInterval(async()=>{try{const status=await request(`/preparation/${id}`);if(!finished&&status.stage)message(status.stage+'…');}catch{}},600);
  try{return await request('/prepare',data);}finally{finished=true;clearInterval(poll);}
}
async function boot() {
  ({user}=await request('/session'));controls();
  const query=new URLSearchParams(location.search);
  if(query.has('id')){id=query.get('id');record=await request(`/${id}`);if(!record)throw Error('No saved texture found.');source=record.source;house=record.house;}
  else {
    const isDemo=query.has('demo');
    const selected=isDemo?{tile:{url:'https://3d.geo.admin.ch/ch.swisstopo.swissbuildings3d.3d/v1/20260520/demo.b3dm',frame:[1,0,0,0,0,1,0,0,0,0,1,0,0,0,0,1],upAxis:'Z'},part:0,feature:0}:JSON.parse(decodeURIComponent(location.hash.slice(1)));
    ({view:launchView,...source}=selected);
    let extracted;
    if(!isDemo){message('Loading the source building from swisstopo…');extracted=await extractBuilding(source);source=extracted.source;}
    geometryKey=sourceKey(source);geometryPromise=Promise.resolve(isDemo?demoTriangles(C):extracted.triangles);
    id=Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',new TextEncoder().encode(sourceKey(source)))),v=>v.toString(16).padStart(2,'0')).join('');
    record=await request(`/${id}`);
    if(record)house=record.house;
    else house=(await prepareLayout({source,triangles:await geometryFor(source)})).house;
    if(isDemo)document.querySelector('header strong').textContent='House texture workshop · demo house';
  }
  populateFaces();views.start(house,source,id,launchView);
  const largest=[...house.faces].sort((a,b)=>b.width*b.height-a.width*a.height)[0];
  const clicked=launchView?.rayDirection&&launchView?.position?pickFace(house,sub(launchView.position,house.origin),launchView.rayDirection):undefined;
  await selectFace(clicked||largest.id,true);await updateSavedTexture();resetView();
  window.houseWorkshop={get state(){return {id,house,record,faceId,handles,user,dirty,views:views.state};},selectFace,preview:updateSavedTexture,viewer,landscape:views.landscape};
  if(user)await refreshReviews();
}
const reviewPoll=setInterval(()=>{if(user&&!busy&&!document.hidden)refreshReviews().catch(()=>{});},30000);
window.addEventListener('pagehide',()=>{clearInterval(reviewPoll);previewVersion++;picker.destroy();views.dispose();viewer.destroy();});
guard(boot)();
