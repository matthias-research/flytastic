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

export function createAddressCache(){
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

export function createHouseNumbers(C,viewer){
  const scene=viewer.scene,cache=createAddressCache(),metadata=new WeakMap();
  const labels=scene.primitives.add(new C.LabelCollection({scene}));
  const active=new Map(),font='bold 13px "Segoe UI", sans-serif';
  let candidates=[],next=0,loading=false,error='';
  function roofs(part){
    if(metadata.has(part))return metadata.get(part);
    const result=[];
    for(let i=0;i<part.featuresLength;i++){
      const feature=part.getFeature(i),roof=roofMetadata(feature);
      if(!roof)continue;
      const point=C.Cartesian3.fromDegrees(roof.longitude,roof.latitude,roof.height);
      result.push({roof,feature,point,part});
    }
    metadata.set(part,result);
    return result;
  }
  function refresh(parts,radius,now){
    const tiles=new Map(),buildings=new Map();
    candidates=[];loading=false;error='';
    for(const part of parts)for(const item of roofs(part)){
      const {roof,point}=item;
      if(C.Cartesian3.distance(point,viewer.camera.positionWC)>radius)continue;
      // Roof and wall parts may repeat the same federal building ID.
      const other=buildings.get(roof.egid);
      if(!other||roof.height>other.roof.height)buildings.set(roof.egid,item);
    }
    for(const {roof,feature,part} of buildings.values()){
      if(!tiles.has(roof.key))tiles.set(roof.key,cache.get(roof.key,now));
      const tile=tiles.get(roof.key);
      if(tile.error){error=tile.error;continue;}
      if(!tile.data){loading=true;continue;}
      for(const [index,p] of numberPositions(roof,tile.data[roof.egid]).entries()){
        const point=C.Cartesian3.fromDegrees(p.longitude,p.latitude,roof.height+2);
        const distance=C.Cartesian3.distance(point,viewer.camera.positionWC);
        // Entrances on different streets may share the same number.
        candidates.push({key:roof.egid+'/'+index,point,feature,part,egid:roof.egid,number:p.number,distance});
      }
    }
    candidates.sort((a,b)=>a.distance-b.distance);
  }
  return {
    frame(ctx,now,width,height,blocked,limit,parts,radius,clips){
      if(now>=next){refresh(parts,radius,now);next=now+180;}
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
      return {labels:shown,loading,error};
    },
    dispose(){cache.dispose();scene.primitives.remove(labels);},
  };
}
