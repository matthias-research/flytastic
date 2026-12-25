import {wgsToSwiss,swissToWgs} from './swiss-coordinates.js';
import {overlaps} from './overlay-layout.js';

export function roofMetadata(feature){
  const get=key=>Number(feature.getProperty(key));
  const egid=get('EGID'),longitude=get('Longitude'),latitude=get('Latitude'),height=get('DACH_MAX');
  if(!Number.isSafeInteger(egid)||egid<=0||!(longitude>5&&longitude<11.5&&latitude>45&&latitude<48.5&&height>0&&height<5000))return;
  const [x,y]=wgsToSwiss(longitude,latitude);
  return {egid,longitude,latitude,height,key:Math.floor(x/10000)+'-'+Math.floor(y/10000)};
}

// A single number belongs above the model centre. Multiple entrances use
// their own Swiss coordinates, but always the height of the matched roof.
export function numberPositions(roof,value){
  if(typeof value==='string'&&value)return [{number:value,longitude:roof.longitude,latitude:roof.latitude}];
  if(!Array.isArray(value))return [];
  if(value.length===1&&typeof value[0]?.[0]==='string'&&value[0][0]&&Number.isFinite(value[0][1])&&Number.isFinite(value[0][2]))return [{number:value[0][0],longitude:roof.longitude,latitude:roof.latitude}];
  const positions=[];
  for(const entry of value){
    if(!Array.isArray(entry))continue;
    const [number,x,y]=entry;
    if(typeof number!=='string'||!number||!Number.isFinite(x)||!Number.isFinite(y))continue;
    const [longitude,latitude]=swissToWgs(x,y);
    positions.push({number,longitude,latitude});
  }
  return positions;
}

// Entrance positions are also needed where older building tiles lack EGIDs.
export function createAddressSpatialIndex(data){
  const cells=new Map();
  for(const [id,entries] of Object.entries(data)){
    const egid=Number(id);if(!Number.isSafeInteger(egid)||egid<=0||!Array.isArray(entries))continue;
    entries.forEach((entry,index)=>{
      if(!Array.isArray(entry))return;
      const [number,x,y]=entry;
      if(typeof number!=='string'||!number||!Number.isFinite(x)||!Number.isFinite(y))return;
      const key=Math.floor(x/50)+','+Math.floor(y/50);
      if(!cells.has(key))cells.set(key,[]);
      const [longitude,latitude]=swissToWgs(x,y);
      cells.get(key).push({egid,number,x,y,longitude,latitude,key:egid+'/'+index});
    });
  }
  return {near(x,y,radius){
    const result=[];
    for(let i=Math.floor((x-radius)/50);i<=Math.floor((x+radius)/50);i++)for(let j=Math.floor((y-radius)/50);j<=Math.floor((y+radius)/50);j++){
      for(const item of cells.get(i+','+j)??[])if(Math.hypot(item.x-x,item.y-y)<=radius)result.push(item);
    }
    return result;
  }};
}

// Intersect the actual roof above the official entrance. Do not assign an
// address to a neighbouring building just because its centre is close by.
export function pickAddressRoof(C,scene,parts,excluded,address){
  const origin=C.Cartesian3.fromDegrees(address.longitude,address.latitude,6000);
  const ground=C.Cartesian3.fromDegrees(address.longitude,address.latitude,0);
  const direction=C.Cartesian3.normalize(C.Cartesian3.subtract(ground,origin,new C.Cartesian3()),new C.Cartesian3());
  const hit=scene.pickFromRay(new C.Ray(origin,direction),[excluded],.1);
  const feature=hit?.object,part=feature?.content;
  if(!hit?.position||!parts.has(part)||typeof feature.getProperty!=='function'||roofMetadata(feature))return;
  const egid=Number(feature.getProperty('EGID'));
  if(Number.isSafeInteger(egid)&&egid>0&&egid!==address.egid)return;
  const height=C.Cartographic.fromCartesian(hit.position).height;
  if(!Number.isFinite(height)||height<0||height>5000)return;
  return {...address,feature,part,point:C.Cartesian3.fromDegrees(address.longitude,address.latitude,height+2)};
}

export function createAddressCache(onChange){
  const tiles=new Map();
  async function load(key,tile){
    try{
      const response=await fetch('/house-numbers/'+key+'.gz',{signal:tile.controller.signal});
      if(!response.ok)throw Error('HTTP '+response.status);
      const bytes=new Uint8Array(await response.arrayBuffer());
      // A static host may already have supplied Content-Encoding: gzip.
      tile.data=bytes[0]===0x1f&&bytes[1]===0x8b
        ?await new Response(new Blob([bytes]).stream().pipeThrough(new DecompressionStream('gzip'))).json()
        :JSON.parse(new TextDecoder().decode(bytes));
    }catch(error){
      if(tile.controller.signal.aborted)return;
      tile.error=error.message;tile.retryAt=performance.now()+30000;
      console.warn('House numbers unavailable for '+key,error.message);
    }
    if(!tile.controller.signal.aborted)onChange?.();
  }
  return {
    get(key,now){
      let tile=tiles.get(key);
      tiles.delete(key);
      if(!tile||now>=tile.retryAt){
        tile={controller:new AbortController()};
        load(key,tile);
      }
      tiles.set(key,tile);
      if(tiles.size>6){
        const oldest=tiles.keys().next().value;
        tiles.get(oldest).controller.abort();tiles.delete(oldest);
      }
      return tile;
    },
    dispose(){for(const tile of tiles.values())tile.controller.abort();tiles.clear();},
  };
}

function inGroundCell(C,point,clips){
  if(!clips)return true;
  if(!clips.rectangles.length)return false;
  const delta=C.Cartesian3.subtract(point,clips.origin,new C.Cartesian3());
  const x=C.Cartesian3.dot(delta,clips.east),y=C.Cartesian3.dot(delta,clips.north);
  return clips.rectangles.some(r=>x>=r.x&&x<=r.z&&y>=r.y&&y<=r.w);
}

export function createHouseNumbers(C,viewer,loop){
  const scene=viewer.scene,metadata=new WeakMap();
  const cache=createAddressCache(()=>{refreshNeeded=true;loop.wake();});
  const labels=scene.primitives.add(new C.LabelCollection({scene}));
  const spatial=new WeakMap(),hits=new Map();
  const active=new Map(),font='bold 13px "Segoe UI", sans-serif';
  let candidates=[],next=0,loading=false,error='';
  let parts=new Set(),radius,clips,position,refreshNeeded=true,dirty=true,retryAt=Infinity;
  let unchecked=[];
  function roofs(part){
    if(metadata.has(part))return metadata.get(part);
    const result=[];
    for(let i=0;i<part.featuresLength;i++){
      const feature=part.getFeature(i),roof=roofMetadata(feature);
      if(!roof){
        const longitude=Number(feature.getProperty('Longitude')),latitude=Number(feature.getProperty('Latitude'));
        if(longitude>5&&longitude<11.5&&latitude>45&&latitude<48.5){
          const [x,y]=wgsToSwiss(longitude,latitude);
          result.push({legacy:true,x,y,key:Math.floor(x/10000)+'-'+Math.floor(y/10000)});
        }
        continue;
      }
      const point=C.Cartesian3.fromDegrees(roof.longitude,roof.latitude,roof.height);
      result.push({roof,feature,point,part});
    }
    metadata.set(part,result);
    return result;
  }
  function refresh(now){
    const tiles=new Map(),buildings=new Map(),legacyKeys=new Set();
    const camera=C.Cartographic.fromCartesian(viewer.camera.positionWC);
    const [east,north]=wgsToSwiss(C.Math.toDegrees(camera.longitude),C.Math.toDegrees(camera.latitude));
    candidates=[];unchecked=[];loading=false;error='';retryAt=Infinity;
    for(const part of parts)for(const item of roofs(part)){
      if(item.legacy){if(Math.hypot(item.x-east,item.y-north)<=radius+100)legacyKeys.add(item.key);continue;}
      const {roof,point}=item;
      if(C.Cartesian3.distance(point,viewer.camera.positionWC)>radius)continue;
      // Roof and wall parts may repeat the same federal building ID.
      const other=buildings.get(roof.egid);
      if(!other||roof.height>other.roof.height)buildings.set(roof.egid,item);
    }
    for(const {roof,feature,part} of buildings.values()){
      if(!tiles.has(roof.key))tiles.set(roof.key,cache.get(roof.key,now));
      const tile=tiles.get(roof.key);
      if(tile.error){error=tile.error;retryAt=Math.min(retryAt,tile.retryAt);continue;}
      if(!tile.data){loading=true;continue;}
      for(const [index,p] of numberPositions(roof,tile.data[roof.egid]).entries()){
        const point=C.Cartesian3.fromDegrees(p.longitude,p.latitude,roof.height+2);
        const distance=C.Cartesian3.distance(point,viewer.camera.positionWC);
        // Entrances on different streets may share the same number.
        candidates.push({key:roof.egid+'/'+index,point,feature,part,egid:roof.egid,number:p.number,distance});
      }
    }
    const entrances=new Map();
    for(const key of legacyKeys){
      if(!tiles.has(key))tiles.set(key,cache.get(key,now));
      const tile=tiles.get(key);
      if(tile.error){error=tile.error;retryAt=Math.min(retryAt,tile.retryAt);continue;}
      if(!tile.data){loading=true;continue;}
      if(!spatial.has(tile.data))spatial.set(tile.data,createAddressSpatialIndex(tile.data));
      for(const address of spatial.get(tile.data).near(east,north,radius))entrances.set(address.key,address);
    }
    for(const address of entrances.values()){
      if(!hits.has(address.key))unchecked.push(address);
      else includeHit(hits.get(address.key));
    }
    for(const key of hits.keys())if(!entrances.has(key))hits.delete(key);
    unchecked.sort((a,b)=>Math.hypot(b.x-east,b.y-north)-Math.hypot(a.x-east,a.y-north));
  }
  function includeHit(hit){
    if(hit)candidates.push({...hit,distance:C.Cartesian3.distance(hit.point,viewer.camera.positionWC)});
  }
  return {
    get dirty(){return dirty;},
    update(now,visible,range,cells){
      const added=[...visible].some(part=>!parts.has(part));
      if(added||visible.size!==parts.size){
        // A miss can become a hit when another roof arrives. Retain hits
        // only while the exact part is visible, even across equal-size swaps.
        for(const [key,hit] of hits)if(hit?!visible.has(hit.part):added)hits.delete(key);
        parts=visible;refreshNeeded=dirty=true;
      }
      if(clips?.signature!==cells?.signature)dirty=true;
      clips=cells;
      if(radius!==range||!C.Cartesian3.equals(position,viewer.camera.positionWC)){
        radius=range;position=C.Cartesian3.clone(viewer.camera.positionWC,position);refreshNeeded=true;
      }
      if(now>=retryAt)refreshNeeded=true;
      if(now>=next&&(refreshNeeded||unchecked.length)){
        if(refreshNeeded){refresh(now);refreshNeeded=false;}
        // Process the remaining legacy entrances without rebuilding the
        // spatial query and every modern roof on each budget slice.
        for(let i=0;i<4&&unchecked.length;i++){
          const address=unchecked.pop(),hit=pickAddressRoof(C,scene,parts,labels,address);
          hits.set(address.key,hit);includeHit(hit);
        }
        candidates.sort((a,b)=>a.distance-b.distance);
        dirty=true;next=now+180;
      }
      loop.wakeAt(refreshNeeded||unchecked.length?next:retryAt);
    },
    frame(ctx,now,width,height,blocked,limit){
      dirty=false;
      const shown=[],used=new Set();
      ctx.save();ctx.font=font;
      for(const item of candidates){
        if(shown.length>=limit)break;
        const {feature,point,egid,number,key}=item;
        if(used.has(key)||!parts.has(item.part)||!inGroundCell(C,point,clips))continue;
        const delta=C.Cartesian3.subtract(point,viewer.camera.positionWC,new C.Cartesian3());
        if(C.Cartesian3.magnitude(delta)>radius||C.Cartesian3.dot(delta,viewer.camera.directionWC)<=viewer.camera.frustum.near)continue;
        const pixel=C.SceneTransforms.worldToWindowCoordinates(scene,point);
        if(!pixel)continue;
        const {x,y}=pixel,half=ctx.measureText(number).width/2+8;
        const box={left:x-half,right:x+half,top:y-23,bottom:y+3};
        if(box.left<0||box.top<0||box.right>width||box.bottom>height||blocked.some(b=>overlaps(box,b)))continue;
        // Lay out against the canvas labels, then let Cesium depth-test the
        // glyphs against the actual terrain, trees and buildings.
        let label=active.get(key);
        if(!label){
          label=labels.add({text:number,font,position:point,id:{houseFeature:feature},
            horizontalOrigin:C.HorizontalOrigin.CENTER,verticalOrigin:C.VerticalOrigin.BOTTOM,
            fillColor:C.Color.WHITE,showBackground:true,backgroundColor:new C.Color(.05,.14,.22,.89),
            backgroundPadding:new C.Cartesian2(4,2),disableDepthTestDistance:0});
          active.set(key,label);
        }
        if(label.id.houseFeature!==feature){label.id={houseFeature:feature};label.position=point;}
        used.add(key);blocked.push(box);shown.push({egid,number,x,y});
      }
      ctx.restore();
      for(const [key,label] of active)if(!used.has(key)){labels.remove(label);active.delete(key);}
      return {labels:shown,loading,error,pending:loading||refreshNeeded||unchecked.length>0};
    },
    dispose(){cache.dispose();scene.primitives.remove(labels);},
  };
}
