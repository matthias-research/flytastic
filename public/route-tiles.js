// Bound both network traffic and decoded geometry while flying across the country.
export function selectRouteTiles(index,view,layers,limit=49){
  const {longitude,latitude,height=0,targetLongitude=longitude,targetLatitude=latitude}=view;
  const radius=Math.max(.12,Math.min(.6,(height*2+6000)/80000));
  const west=Math.min(longitude,targetLongitude)-radius,east=Math.max(longitude,targetLongitude)+radius;
  const south=Math.min(latitude,targetLatitude)-radius,north=Math.max(latitude,targetLatitude)+radius;
  return Object.entries(index.tiles).filter(([key,tile])=>{
    const [x,y]=key.split('-').map(Number),step=index.step;
    return (x+1)*step>=west&&x*step<=east&&(y+1)*step>=south&&y*step<=north&&tile.layers.some(id=>layers.includes(id));
  }).sort(([a],[b])=>{
    const score=key=>{const [x,y]=key.split('-').map(Number),lon=(x+.5)*index.step,lat=(y+.5)*index.step;
      return Math.min((lon-longitude)**2+(lat-latitude)**2,(lon-targetLongitude)**2+(lat-targetLatitude)**2);};
    return score(a)-score(b)||a.localeCompare(b);
  }).slice(0,limit).map(([key])=>key);
}

export function createRouteTileStore(fetcher=fetch,onChange){
  let index,indexRequest,desired=[],signature='',active=true,revision=0,error='',committed=[];
  const cache=new Map(),pending=new Map(),failed=new Set();
  function commit(){
    if(desired.some(key=>!cache.has(key)&&!failed.has(key)))return;
    const unique=new Map();
    for(const key of desired)for(const way of cache.get(key)?.ways??[])unique.set(way.id,way);
    committed=[...unique.values()];revision++;onChange?.();
    // Keep a small decoded cache for turns and backtracking.
    for(const key of cache.keys())if(cache.size>64&&!desired.includes(key))cache.delete(key);
  }
  function pump(){
    if(!active||!index)return;
    for(const key of desired){
      if(pending.size>=2)break;
      if(cache.has(key)||pending.has(key)||failed.has(key))continue;
      const controller=new AbortController();pending.set(key,controller);
      (async()=>{
        try{
          const response=await fetcher('/overlays/routes/'+index.tiles[key].file,{signal:controller.signal});
          if(!response.ok)throw Error('Route tile HTTP '+response.status);
          const stream=response.body.pipeThrough(new DecompressionStream('gzip'));
          const data=await new Response(stream).json();
          if(data.format!=='flytastic-ways-v1'||!Array.isArray(data.ways))throw Error('Invalid route tile');
          if(!controller.signal.aborted)cache.set(key,data);
        }catch(reason){if(!controller.signal.aborted){failed.add(key);error=reason.message;}}
        finally{if(pending.get(key)===controller)pending.delete(key);if(!controller.signal.aborted){commit();pump();}}
      })();
    }
  }
  return {
    update(view,layers){
      active=true;
      if(!index){
        if(!indexRequest){
          const controller=indexRequest=new AbortController();
          fetcher('/overlays/routes/index.json',{signal:controller.signal}).then(async response=>{
            if(!response.ok)throw Error('Route index HTTP '+response.status);
            const data=await response.json();
            if(data.format!=='flytastic-route-index-v1'||data.step!==.1||!data.tiles)throw Error('Invalid route index');
            if(!controller.signal.aborted)index=data;
          }).catch(reason=>{if(!controller.signal.aborted)error=reason.message;})
            .finally(()=>{if(!controller.signal.aborted)onChange?.();});
        }
        return;
      }
      const next=selectRouteTiles(index,view,layers),nextSignature=[...next].sort().join(',');
      if(signature!==nextSignature){
        desired=next;signature=nextSignature;error='';failed.clear();
        for(const [key,controller] of pending)if(!desired.includes(key)){controller.abort();pending.delete(key);}
        commit();
      }
      pump();
    },
    get indexed(){return Boolean(index);},
    retry(){failed.clear();error='';if(!index)indexRequest=undefined;signature='';},
    get state(){return {ways:committed,revision,error,loading:!error&&(!index||desired.some(key=>!cache.has(key)&&!failed.has(key)))};},
    clear(){active=false;indexRequest?.abort();indexRequest=undefined;for(const controller of pending.values())controller.abort();pending.clear();desired=[];signature='';committed=[];failed.clear();error='';revision++;},
  };
}
