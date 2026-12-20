import {DETAIL,TILE_DETAIL,regionDistance} from './near-detail-policy.js';

// A load-time provider choice, not a terrain editor. Coarse tiles use the
// existing surface provider; native level 16 tiles use the existing ground
// provider. Hold refinement at their parent until complete scenery is ready.
export function createTileDetailTerrain(C,viewer,ground,surface) {
  if(C.VERSION!=='1.146.0')throw Error('Unsupported tile-detail renderer');
  const globe=viewer.scene.globe._surface,tileProvider=globe._tileProvider,originalRefine=tileProvider.canRefine;
  const groups=new Map(),demand=new Map(),infoCache=new Map(),groundData=new WeakSet();
  let active=false,viewMode=false,disposed=false,revision=0,renderFrame=-1,clip,origin,east,north;
  const bounds=r=>[r.west,r.south,r.east,r.north];
  function groupFor(tile) {
    const scale=2**(tile.level-TILE_DETAIL.groupLevel),x=Math.floor(tile.x/scale),y=Math.floor(tile.y/scale),id=`${TILE_DETAIL.groupLevel}/${x}/${y}`;
    let info=infoCache.get(id);
    if(!info){info={id,x,y,bounds:bounds(ground.tilingScheme.tileXYToRectangle(x,y,TILE_DETAIL.groupLevel))};infoCache.set(id,info);if(infoCache.size>128)infoCache.delete(infoCache.keys().next().value);}
    return info;
  }
  tileProvider.canRefine=function(tile) {
    if(viewMode)return originalRefine.call(this,tile);
    if(tile.level<TILE_DETAIL.groupLevel)return originalRefine.call(this,tile);
    if(!active||disposed)return false;
    const info=groupFor(tile),camera=viewer.camera.positionCartographic;
    const distance=regionDistance(info.bounds,camera.longitude,camera.latitude);
    if(distance>DETAIL.radius)return false;
    demand.set(info.id,{...info,distance});
    return Boolean(groups.get(info.id)?.ready)&&originalRefine.call(this,tile);
  };
  function tagGround(data) {
    if(!data||groundData.has(data))return data;groundData.add(data);
    // Source detail stops at this level. Cesium may still make cheap upsampled
    // descendants; provenance follows them without copying any height grids.
    data.isChildAvailable=()=>false;
    const upsample=data.upsample;
    if(upsample)data.upsample=function(...args){const p=upsample.apply(this,args);return p&&Promise.resolve(p).then(tagGround);};
    return data;
  }
  const provider={
    tilingScheme:ground.tilingScheme,credit:ground.credit,errorEvent:ground.errorEvent,availability:ground.availability,
    hasWaterMask:false,hasVertexNormals:true,
    getLevelMaximumGeometricError:l=>ground.getLevelMaximumGeometricError(l),
    getTileDataAvailable:(x,y,l)=>l>TILE_DETAIL.level?false:ground.getTileDataAvailable(x,y,l),
    loadTileDataAvailability:(x,y,l)=>ground.loadTileDataAvailability(x,y,l),
    requestTileGeometry(x,y,level,request) {
      if(disposed)return undefined;
      if(level<TILE_DETAIL.level)return surface.requestTileGeometry(x,y,level,request);
      if(!groups.get(groupFor({x,y,level}).id)?.ready)return undefined;
      const p=ground.requestTileGeometry(x,y,level,request);return p&&Promise.resolve(p).then(tagGround);
    },
  };
  function anchor() {
    const camera=viewer.camera.positionCartographic,p=C.Cartesian3.fromRadians(camera.longitude,camera.latitude,0);
    if(origin&&C.Cartesian3.distance(p,origin)<5000)return;
    origin=p;const frame=C.Transforms.eastNorthUpToFixedFrame(p);
    east=new C.Cartesian3(frame[0],frame[1],frame[2]);north=new C.Cartesian3(frame[4],frame[5],frame[6]);renderFrame=-1;
  }
  function clips() {
    const frame=viewer.scene._frameState.frameNumber;if(clip&&frame===renderFrame)return clip;renderFrame=frame;
    const cells=new Map();
    if(active&&origin)for(const tile of globe._tilesToRender) {
      if(tile.level<TILE_DETAIL.level||!groups.get(groupFor(tile).id)?.ready)continue;
      const scale=2**(tile.level-TILE_DETAIL.level),x=Math.floor(tile.x/scale),y=Math.floor(tile.y/scale),id=`${x}/${y}`;
      let cell=cells.get(id);if(!cell){cell={x,y,ready:true};cells.set(id,cell);}
      if(!groundData.has(tile.data?.terrainData))cell.ready=false;
    }
    const visible=[...cells].filter(([,c])=>c.ready).sort(([a],[b])=>a.localeCompare(b)).slice(0,TILE_DETAIL.maxGroups*4);
    const rectangles=visible.map(([,cell])=>{
      const r=ground.tilingScheme.tileXYToRectangle(cell.x,cell.y,TILE_DETAIL.level),xs=[],ys=[];
      for(const lon of [r.west,r.east])for(const lat of [r.south,r.north]) {
        const delta=C.Cartesian3.subtract(C.Cartesian3.fromRadians(lon,lat,0),origin,new C.Cartesian3());
        xs.push(C.Cartesian3.dot(delta,east));ys.push(C.Cartesian3.dot(delta,north));
      }
      return new C.Cartesian4(Math.min(...xs)-.5,Math.min(...ys)-.5,Math.max(...xs)+.5,Math.max(...ys)+.5);
    });
    clip={signature:`${revision}:${visible.map(([id])=>id).join(',')}`,origin,east,north,rectangles};return clip;
  }
  return {
    provider,
    setViewMode(value){viewMode=Boolean(value);},
    get selectionKey(){return [...groups.keys()].join(',');},
    get regions(){return [...groups.values()].map(({id,bounds})=>({id,bounds}));},
    setActive(value) {
      active=value;
      if(!active&&(groups.size||demand.size)){groups.clear();demand.clear();revision++;renderFrame=-1;}
    },
    frame() {
      if(disposed||!active)return;
      const next=[...demand.values()].sort((a,b)=>a.distance-b.distance||Number(groups.has(b.id))-Number(groups.has(a.id))).slice(0,TILE_DETAIL.maxGroups);
      demand.clear();
      const ids=new Set(next.map(g=>g.id));let changed=false;
      for(const id of groups.keys())if(!ids.has(id)){groups.delete(id);changed=true;}
      for(const info of next)if(!groups.has(info.id)){groups.set(info.id,{...info,ready:false});changed=true;}
      if(changed){revision++;renderFrame=-1;anchor();}
    },
    setCoverage(results) {
      for(const result of results||[]){const g=groups.get(result.id);if(g){g.urls=result.urls;g.error=result.error;g.ready=false;}}
      renderFrame=-1;
    },
    updateReady(isReady) {
      for(const g of groups.values())g.ready=Boolean(g.urls&&!g.error&&g.urls.every(isReady));
    },
    clips,
    get status(){return {level:TILE_DETAIL.level,groups:groups.size,readyGroups:[...groups.values()].filter(g=>g.ready).length,
      groundCells:clips().rectangles.length,requiredSources:new Set([...groups.values()].flatMap(g=>g.urls||[])).size,
      error:[...groups.values()].find(g=>g.error)?.error||''};},
    dispose(){if(disposed)return;disposed=true;tileProvider.canRefine=originalRefine;groups.clear();demand.clear();},
  };
}
