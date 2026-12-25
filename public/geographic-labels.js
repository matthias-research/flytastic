import { wgsToSwiss } from './swiss-coordinates.js';
import { overlaps, labelBox } from './overlay-layout.js';
import {createRouteLabels} from './route-labels.js';
import { validatePlaceFlags, validateVillageFlags, resolvePlaceFlag, fetchFlagBytes } from './overlay-flags.js';

function placeStyle(ctx){
  ctx.font='600 14px "Segoe UI",sans-serif';ctx.textAlign='center';ctx.textBaseline='bottom';
  ctx.lineJoin='round';ctx.lineWidth=3;ctx.strokeStyle='#172b31';
}
function drawPlace(ctx,x,y,text,peak,sheet,flag){
  ctx.fillStyle=peak?'#fff0bf':'#ffffff';
  ctx.strokeText(text,x,y);ctx.fillText(text,x,y);
  if(sheet)ctx.drawImage(sheet,...flag.rect,x-14,y-47,28,28);
}

// Keep drawing the last completed selection while the next one is prepared.
// Each yield is a budget checkpoint, except 'waiting' which ends this frame.
export function createLabelSelection(renderer,groups,enabled,clock=()=>performance.now()){
  let selected=[],pending,next=0,lastView;
  function* select(state,width,height){
    const [east,,z]=state.eye,candidates=[];
    for(const [key,entries] of Object.entries(groups))if(enabled[key]){
      for(let i=0;i<entries.length;i++){
        if(i%256===0)yield;
        const p=entries[i],dx=p.east-east,dy=p.north+z;
        const limit=key==='peaks'?65:p.kind==='city'?80:p.kind==='town'?35:12;
        const squared=dx*dx+dy*dy;
        if(squared>limit*limit)continue;
        const weight=key==='peaks'?1+p.elevation/2000:p.kind==='city'?5:p.kind==='town'?2:1;
        candidates.push({p,priority:squared/(weight*weight)});
      }
    }
    candidates.sort((a,b)=>a.priority-b.priority);
    const places=candidates.slice(0,180).map(c=>c.p);
    yield;
    const heights=renderer.labelAltitudes?yield* renderer.labelAltitudes(places):undefined;
    const result=[],count={villages:0,peaks:0};
    for(const [i,p] of places.entries()){
      if(!enabled[p.group]||count[p.group]>=40)continue;
      yield;
      let altitude=heights?.[i];
      if(!heights){
        const ground=renderer.labelGround(p);
        if(!Number.isFinite(ground)||ground<=0)continue;
        altitude=Math.max(ground,p.group==='peaks'?p.elevation/1000:ground)+.045;
        yield;
      }
      if(!Number.isFinite(altitude))continue;
      const pixel=renderer.projectLabel(p,altitude,state);
      if(!pixel||pixel.x<0||pixel.x>width||pixel.y<0||pixel.y>height)continue;
      if(!heights&&!renderer.labelVisible(p,altitude,state))continue;
      const text=p.group==='peaks'?`▲ ${p.name} · ${Math.round(p.elevation).toLocaleString('en-CH')} m`:p.name;
      result.push({p,altitude,text});count[p.group]++;
    }
    return result;
  }
  return {
    invalidate(){next=0;lastView=undefined;},
    get pending(){return Boolean(pending);},
    frame(state,now,width,height,view){
      if(!pending&&now>=next&&(view===undefined||view!==lastView)){
        pending=select(state,width,height);next=now+250;lastView=view;
      }
      const deadline=clock()+1;
      while(pending&&clock()<deadline){
        const {done,value}=pending.next();
        if(done){selected=value;pending=undefined;}
        else if(value==='waiting')break;
      }
      return selected;
    },
  };
}

// One bounded canvas overlay shared by both renderers. Terrain reads use only
// existing local/loaded data; optional labels never trigger scenery requests.
export function createGeographicLabels(renderer,setCredit,wake) {
  const canvas=document.getElementById('geographic-labels'),ctx=canvas.getContext('2d');
  const message=document.getElementById('overlay-status');
  const controller=new AbortController(),signal=controller.signal;
  const groups={villages:[],peaks:[]},enabled={},status={villages:'loading',peaks:'loading',flags:'loading',villageFlags:'loading',villageImages:0,shown:0};
  const loadErrors={};
  const drawRoutes=createRouteLabels(renderer);
  const selection=createLabelSelection(renderer,groups,enabled);
  let flags,image,villageFlags,villageImage,destroyed=false;
  let dirty=true,lastView,lastSelection,lastRoutes,lastWalkLabels;
  const panels=document.querySelectorAll('header,aside,.place-search,.flight-controls,footer,#message,#renderer-credits,#overlay-credits,#view-menu,#locate,.telemetry,#house-card');
  function invalidate(){dirty=true;wake();}
  const observer=new ResizeObserver(invalidate);
  for(const panel of panels)observer.observe(panel);
  const controls={villages:document.getElementById('village-names'),peaks:document.getElementById('mountain-peaks')};
  const params=new URLSearchParams(location.search);
  function report() {
    invalidate();
    message.textContent=Object.entries(status).filter(([,value])=>value==='error').map(([key])=>`${key==='villageFlags'?'Village-specific flags':key==='flags'?'Flags':key==='peaks'?'Mountain peaks':'Village names'} unavailable${loadErrors[key]?`: ${loadErrors[key]}`:'.'}`).join(' ');
    setCredit(Object.keys(groups).some(key=>enabled[key]&&status[key]==='ready'));
  }
  for(const [key,control] of Object.entries(controls)) {
    enabled[key]=params.get(key)!=='0';control.checked=enabled[key];
    control.onchange=()=>{
      enabled[key]=control.checked;selection.invalidate();
      const url=new URL(location.href);url.searchParams.set(key,enabled[key]?'1':'0');history.replaceState(null,'',url);report();
    };
  }
  async function asset(file,max,timeout=60000) {
    for(let attempt=0;attempt<2;attempt++) {
      try{return await fetchFlagBytes(`/overlays/${file}`,AbortSignal.any([signal,AbortSignal.timeout(timeout)]),max);}
      catch(error){if(signal.aborted||attempt||!['TimeoutError','TypeError'].includes(error.name)&&!/HTTP (429|5\d\d)/.test(error.message))throw error;}
    }
  }
  async function json(file,max=2*1024*1024) {
    return JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(await asset(file,max,30000)));
  }
  async function load(key,file) {
    try {
      const data=await json(file);
      if(!Array.isArray(data.places)||!data.places.length||data.places.length>20000)throw Error('Invalid label dataset');
      const seen=new Set();
      groups[key]=data.places.map(p=>{
        if(!Number.isSafeInteger(p.id)||seen.has(p.id)||typeof p.name!=='string'||!p.name.trim()||p.name.length>300||
          !Number.isFinite(p.longitude)||!Number.isFinite(p.latitude)||p.longitude<5||p.longitude>11.5||p.latitude<45||p.latitude>48.5||
          (key==='peaks'&&(!Number.isFinite(p.elevation)||p.elevation<=0||p.elevation>5000))||
          (key==='villages'&&!['city','town','village'].includes(p.kind)))throw Error('Invalid label feature');
        seen.add(p.id);
        const [east,north]=wgsToSwiss(p.longitude,p.latitude);
        return {...p,east:east/1000,north:north/1000,group:key};
      });
      if(destroyed)return;
      status[key]='ready';controls[key].disabled=false;selection.invalidate();
      if(key==='villages')loadFlags();
    } catch(error) {if(!destroyed){status[key]='error';loadErrors[key]=error.message;console.warn(`Optional ${key} overlay: ${error.message}`);}}
    report();
  }
  async function loadFlags() {
    let url;
    try {
      flags=validatePlaceFlags(await json('flags.json'),groups.villages);
      // Start village artwork alongside the much larger municipality sheet.
      loadVillageFlags(flags);
      const bytes=await asset(flags.sheet.file,8*1024*1024);
      const header=new DataView(bytes.buffer,bytes.byteOffset,bytes.byteLength);
      if(bytes.length<24||header.getUint32(0)!==0x89504e47||header.getUint32(16)!==flags.sheet.width||header.getUint32(20)!==flags.sheet.height)throw Error('Invalid flag image');
      url=URL.createObjectURL(new Blob([bytes],{type:'image/png'}));
      const decoded=new Image();decoded.src=url;await decoded.decode();
      if(!destroyed){image=decoded;status.flags='ready';}
    } catch(error){if(!destroyed){status.flags='error';loadErrors.flags=error.message;console.warn(`Optional flags: ${error.message}`);}}
    finally{if(url)URL.revokeObjectURL(url);report();}
  }
  async function loadVillageFlags(base) {
    let url;
    try {
      const assets=validateVillageFlags(await json('village-flags.json'),groups.villages,base);
      if(assets.sheet) {
        const bytes=await asset(assets.sheet.file,8*1024*1024);
        const h=new DataView(bytes.buffer,bytes.byteOffset,bytes.byteLength);
        if(bytes.length<24||h.getUint32(0)!==0x89504e47||h.getUint32(16)!==assets.sheet.width||h.getUint32(20)!==assets.sheet.height)throw Error('Invalid village image');
        url=URL.createObjectURL(new Blob([bytes],{type:'image/png'}));
        const decoded=new Image();decoded.src=url;await decoded.decode();
        if(destroyed)return;villageImage=decoded;
      }
      if(!destroyed){villageFlags=assets;status.villageFlags='ready';status.villageImages=assets.mapping.size;}
    } catch(error){if(!destroyed){status.villageFlags='error';loadErrors.villageFlags=error.message;console.warn(`Optional village images: ${error.message}`);}}
    finally{if(url)URL.revokeObjectURL(url);report();}
  }
  load('villages','villages.json');load('peaks','peaks.json');
  return {
    villagesInMunicipality(id){
      return groups.villages.filter(p=>!id||!flags?.mapping.has(p.id)||flags.mapping.get(p.id)===id);
    },
    get status(){return {...status,errors:{...loadErrors},enabled:{...enabled},counts:{villages:groups.villages.length,peaks:groups.peaks.length}};},
    get pending(){return selection.pending;},
    frame(state,now,clearance) {
      const width=canvas.clientWidth,height=canvas.clientHeight,dpr=Math.min(devicePixelRatio,2);
      const view=[...state.eye,state.yaw,state.pitch,state.roll,state.near,width,height,dpr,renderer.terrainRevision].join('/');
      const selected=selection.frame(state,now,width,height,view);
      const walkLabels=renderer.walkLabels;
      const routes=[renderer.routeRevision,clearance].join('/');
      const numbers=Boolean(renderer.updateHouseNumbers?.(now));
      if(!dirty&&view===lastView&&selected===lastSelection&&routes===lastRoutes&&walkLabels===lastWalkLabels&&
        numbers===Boolean(status.houseNumbers)&&!renderer.houseNumbersChanged&&!drawRoutes.due(now))return;
      dirty=false;lastView=view;lastSelection=selected;lastRoutes=routes;lastWalkLabels=walkLabels;
      if(canvas.width!==Math.round(width*dpr)||canvas.height!==Math.round(height*dpr)){canvas.width=Math.round(width*dpr);canvas.height=Math.round(height*dpr);}
      ctx.setTransform(dpr,0,0,dpr,0,0);ctx.clearRect(0,0,width,height);status.shown=0;
      const blocked=[...panels]
        .filter(el=>!el.hidden).map(el=>el.getBoundingClientRect()).filter(r=>r.width&&r.height);
      placeStyle(ctx);
      walkLabels?.begin();
      for(const {p,altitude,text} of selected) {
        if(!enabled[p.group])continue;
        const pixel=renderer.projectLabel(p,altitude,state);if(!pixel)continue;
        const peak=p.group==='peaks',flag=!peak&&resolvePlaceFlag(p.id,flags,villageFlags);
        const sheet=flag&&(flag.sheet==='village'?villageImage:image);
        const box=labelBox(pixel,ctx.measureText(text).width,Boolean(sheet));
        if(box.left<0||box.right>width||box.top<0||box.bottom>height||blocked.some(b=>overlaps(box,b)))continue;
        // Keep collision priority independent of what the depth test hides.
        blocked.push(box);
        if(walkLabels){
          const w=Math.max(30,Math.ceil(box.right-box.left)),h=sheet?52:26;
          const id=p.group+'/'+p.id+'/'+(sheet?flag.sheet:'none');
          walkLabels.place(id,p,altitude,w,h,3,(pen,x,y)=>{
            placeStyle(pen);drawPlace(pen,x,y,text,peak,sheet,flag);
          });
        }else drawPlace(ctx,pixel.x,pixel.y,text,peak,sheet,flag);
        if(++status.shown>=48)break;
      }
      status.routes=drawRoutes(ctx,state,now,width,height,blocked,48-status.shown,clearance);
      status.shown+=status.routes.length;
      status.houseNumbers=renderer.layoutHouseNumbers?.(ctx,now,width,height,blocked,48-status.shown);
      status.shown+=status.houseNumbers?.labels.length??0;
    },
    dispose(){destroyed=true;observer.disconnect();controller.abort();renderer.walkLabels?.dispose();ctx.clearRect(0,0,canvas.width,canvas.height);},
  };
}
