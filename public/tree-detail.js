import {createTreeDraw} from './tree-draw.js';
import {DETAIL} from './near-detail-policy.js';

const outerRange=1500;
// Shared instance buffers for the whole view. A tree in a crossfade can
// occupy a slot in both buffers, so bound the total by the larger buffer.
const capacity={close:6144,medium:12288};
const steps=t=>Math.round(16*Math.max(0,Math.min(1,t)));

// A tile can straddle the camera or extend well past the edges of the view.
// Test individual crowns/trunks before spending a slot on them. The bounding
// sphere encloses the source and replacement meshes, including the roots.
function inView(v,i,planes,distance){
  if(!planes)return true;
  const scale=v[i+3],h=.44*scale;
  const x=v[i]+h*(v[i+5]*v[i+9]-v[i+6]*v[i+8]);
  const y=v[i+1]+h*(v[i+6]*v[i+7]-v[i+4]*v[i+9]);
  const z=v[i+2]+h*(v[i+4]*v[i+8]-v[i+5]*v[i+7]);
  // Cover the motion allowed between selection updates at the viewport edges.
  const radius=.58*scale+4+distance*.02;
  for(const p of planes)if(p.x*x+p.y*y+p.z*z+p.w< -radius)return false;
  return true;
}

// Distance to the trunk segment, so a tall tree still looks detailed when
// seen alongside the crown. Source X and Y span the horizontal plane.
export function treeDistance(v,i,eye){
  const x=eye.x-v[i],y=eye.y-v[i+1],z=eye.z-v[i+2];
  const ux=v[i+5]*v[i+9]-v[i+6]*v[i+8],uy=v[i+6]*v[i+7]-v[i+4]*v[i+9],uz=v[i+4]*v[i+8]-v[i+5]*v[i+7];
  const h=Math.max(0,Math.min(v[i+3],x*ux+y*uy+z*uz));
  const dx=x-h*ux,dy=y-h*uy,dz=z-h*uz;
  return Math.sqrt(dx*dx+dy*dy+dz*dz);
}

export function treeVariant(x,y,z){
  // The tiles carry no species labels. Keep the visual choice stable across
  // tile reloads and refinements, with broadleaf trees more common.
  const hash=Math.imul(Math.round(x*4),73856093)^Math.imul(Math.round(y*4),19349663)^Math.imul(Math.round(z*4),83492791);
  // Discard low bits shared by positions on the same quantization grid.
  return [0,1,0,1,2,3][(hash>>>8)%6];
}

export function sourceColor(rgb,id,coverage){
  const r=rgb[id*3],g=rgb[id*3+1],b=rgb[id*3+2];
  if(!coverage||coverage===16)return [r,g,b];
  const blue=Math.round(b/17);
  return [(r&252)|(blue>>2),(g&252)|(blue&3),239+coverage];
}

export function createTreeDetail(C,viewer,warmup,{makeDraw=createTreeDraw}={}){
  let draw,selected=new Map(),lastEye,lastDirection,lastTime=-Infinity,lastRadius,lastOuter;
  let lastSelection,previousTiles=[];
  let closeCount=0,mediumCount=0,farthest=0,farthestIntermediate=0;
  let previousTime,slowMs=0,fastMs=0,quality=1;
  const counts=new Uint32Array(outerRange);
  // Keep the nearby forest intact under sustained load. Short stalls during
  // streaming never switch the whole view back to the source trees.
  function updateBudget(now){
    const dt=now-previousTime;previousTime=now;
    slowMs=dt>34&&dt<250?slowMs+dt:0;
    fastMs=dt>0&&dt<24?fastMs+dt:0;
    if(slowMs>500)quality=Math.max(.125,quality*Math.exp(-dt/1200));
    if(fastMs>2000)quality=Math.min(1,quality*Math.exp(dt/4000));
  }
  // Find the distance containing the nearest complete metres of forest.
  // This avoids sorting thousands of instances or choosing by tree size.
  function rangeFor(radius,slots){
    for(let m=0;m<radius;m++){
      slots-=counts[m];
      if(slots<0)return m;
    }
    return radius;
  }
  function choose(entries,frame,eye,radius,outer,ready){
    const tiles=[],trees=[];
    const camera=viewer.camera;
    const planes=camera.frustum?.computeCullingVolume(eye,camera.directionWC,camera.upWC).planes;
    let budget=DETAIL.maxFeatures*Math.ceil(outer/100);
    // Visit nearby tiles first so a large radius cannot exhaust the scan
    // budget on distant forests before reaching the trees beside the camera.
    for(const [tile,e] of entries){
      if(!e.trees||!e.ready||!e.gpuReady||e.visibleFrame!==frame-1)continue;
      const sphere=tile.boundingSphere;
      const distance=C.Cartesian3.distance(eye,sphere.center)-sphere.radius;
      if(distance<=outer+10)tiles.push({e,distance});
    }
    // Keep drawing the selected instances every frame. Only rescan individual
    // trees if the frustum, quality budget or actual source tiles have changed.
    const key=[eye.x,eye.y,eye.z,radius,outer,quality,ready,...(planes??[]).flatMap(p=>[p.x,p.y,p.z,p.w])].join('/');
    if(key===lastSelection&&tiles.length===previousTiles.length&&tiles.every(({e},i)=>e===previousTiles[i]))return selected;
    lastSelection=key;previousTiles=tiles.map(t=>t.e);
    counts.fill(0);
    for(const tile of tiles.sort((a,b)=>a.distance-b.distance)){
      const e=tile.e;
      for(let part=0;part<e.trees.length;part++){
        const values=e.trees[part];if(!values)continue;
        for(let index=0;index<values.length&&budget>0;index+=10,budget--){
          const distance=treeDistance(values,index,eye);
          if(!(distance<outer&&values[index+3]>0&&values[index+3]<100))continue;
          if(!inView(values,index,planes,distance))continue;
          counts[Math.floor(distance)]++;
          trees.push({e,part,values,index,id:index/10,distance,rgb:e.treeColors[part]});
        }
      }
      if(!budget)break;
    }
    const next=new Map();
    const end=rangeFor(outer,capacity.medium*quality);
    const closeEnd=rangeFor(Math.min(radius,outer),capacity.close*quality);
    const fade=Math.min(60,closeEnd*.25);
    for(const tree of trees){
      const {e,index,values,distance,part,id}=tree;
      if(distance>=end)continue;
      // Fade at the effective distance limits, including when a dense forest
      // fills the buffers. Small trees get the same treatment as their neighbours.
      tree.coverage=steps((end-distance)/(end*.1));
      if(!tree.coverage)continue;
      tree.close=distance<closeEnd?Math.min(tree.coverage,steps((closeEnd-distance)/fade)):0;
      tree.variant=treeVariant(values[index],values[index+1],values[index+2]);
      if(!next.has(e))next.set(e,new Map());
      next.get(e).set(part*DETAIL.maxFeatures+id,tree);
    }
    return next;
  }
  function apply(e,tree,coverage){
    const f=e.parts[tree.part].getFeature(tree.id);
    f.show=coverage!==16;
    if(f.show)f.color=C.Color.fromBytes(...sourceColor(tree.rgb,tree.id,coverage));
  }
  return {
    begin(entries,frame,now,walking,enabled,radius=100,sceneryRadius=0){
      closeCount=mediumCount=farthest=farthestIntermediate=0;
      const outer=Math.min(outerRange,sceneryRadius||outerRange);
      const ready=draw?.begin(enabled,outer);
      if(!enabled){selected.clear();previousTiles=[];lastSelection=lastEye=previousTime=undefined;return;}
      updateBudget(now);
      const eye=viewer.camera.positionWC,direction=viewer.camera.directionWC;
      if(lastEye&&radius===lastRadius&&outer===lastOuter&&now-lastTime<250){
        const delta=C.Cartesian3.distance(eye,lastEye);
        const turned=direction&&(!lastDirection||C.Cartesian3.distance(direction,lastDirection)>.02);
        if(!turned&&(delta<.5||(delta<4&&now-lastTime<40)))return;
      }
      selected=choose(entries,frame,eye,radius,outer,ready);
      if(selected.size&&!draw)draw=makeDraw(C,viewer,warmup,capacity);
      if(!ready)selected.clear();
      lastEye=C.Cartesian3.clone(eye,lastEye);lastTime=now;lastRadius=radius;
      if(direction)lastDirection=C.Cartesian3.clone(direction,lastDirection);
      lastOuter=outer;
    },
    // Cesium fires tileVisible just before updating its feature texture.
    // Draw and suppress originals only for the same set of visible tiles.
    visible(e){
      const next=selected.get(e),previous=e.replaced;
      if(previous!==next){
        if(previous)for(const [id,tree] of previous)if(!next?.has(id))apply(e,tree,0);
        if(next)for(const [id,tree] of next)if(previous?.get(id)?.coverage!==tree.coverage)apply(e,tree,tree.coverage);
        e.replaced=next;
      }
      if(!next)return;
      for(const tree of next.values()){
        if(tree.close){
          draw.add(tree,true,0,tree.close);closeCount++;
          farthest=Math.max(farthest,tree.distance);
        }
        if(tree.coverage>tree.close){
          draw.add(tree,false,tree.close,tree.coverage);mediumCount++;
          farthestIntermediate=Math.max(farthestIntermediate,tree.distance);
        }
      }
    },
    get pending(){return draw?.pending;},
    get status(){return {close:closeCount,medium:mediumCount};},
    get farthestMeters(){return farthest;},
    get farthestIntermediateMeters(){return farthestIntermediate;},
    dispose(){selected.clear();draw?.dispose();},
  };
}
