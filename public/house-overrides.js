import {loadHouseModel} from './house-model.js';
import {housesOverlap,sourceMembers,buildingUuid,resolveHouseMembers} from './house-source.js';
import {extractBuilding} from './house-building.js';
import {facadeStyle} from './building-appearance.js';

// Only parameter edits replace scenery. Leave archived paint and photo
// records untouched, including on houses that have no new edits.
export function createHouseOverrides(C,viewer,shaderFactory,warmup,excludeHouse) {
  let disposed=false;
  const abort=new AbortController();
  const manifest=fetch('/api/house-appearance',{signal:abort.signal}).then(r=>{if(!r.ok)throw Error('House index unavailable');return r.json();})
    .then(items=>items.filter(item=>item.appearance===true))
    .catch(()=>[]);
  async function attach(entry) {
    entry.customStarted=true;
    const records=await manifest;if(disposed||entry.dead||!records.length)return;
    const identities=entry.parts.map(part=>Array.from({length:part.featuresLength},(_,i)=>{const f=part.getFeature(i);return f.getProperty('UUID')||f.getProperty('gml:id');}));
    const items=records.filter(r=>(r.source.tile.url===entry.tile.url&&JSON.stringify(r.source.tile.frame)===JSON.stringify(entry.tile.frame)||
      r.source.buildingId&&identities.some(part=>part.some(value=>buildingUuid(value)===r.source.buildingId)))&&
      !(excludeHouse&&(housesOverlap(r.source,excludeHouse)||r.source.buildingId&&r.source.buildingId===excludeHouse.buildingId)));
    for(const item of items) {
      if(disposed||entry.dead)return;
      let owned;
      try {
        const url=`/api/house-appearance/${item.id}?slot=draft`;
        entry.overrideAbort||=new AbortController();
        const response=await fetch(url,{signal:AbortSignal.any([abort.signal,entry.overrideAbort.signal])});
        if(!response.ok)throw Error('House record unavailable');
        const record=await response.json();if(!record?.appearance||disposed||entry.dead)continue;
        let source=record.source;
        if(source.buildingId) {
          const part=identities.findIndex(values=>values.some(value=>buildingUuid(value)===source.buildingId));
          if(part<0)continue;
          const feature=identities[part].findIndex(value=>buildingUuid(value)===source.buildingId);
          source={tile:entry.tile,...resolveHouseMembers(identities,part,feature)};
        }
        const buffer=await (await fetch(entry.blob,{signal:entry.overrideAbort.signal})).arrayBuffer();
        const members=sourceMembers(source);
        const features=members.map(m=>{const part=entry.parts[m.part];return part&&m.feature<part.featuresLength?part.getFeature(m.feature):undefined;});
        if(features.some(f=>!f))continue;
        const first=features[0],{part,feature}=source;
        const style=facadeStyle(first.getProperty('UUID')||first.getProperty('gml:id'),first.getProperty('EGID')||`${entry.tile.url}:${part}:${feature}`);
        const roofs=Object.fromEntries(members.map((m,i)=>[m.part+':'+m.feature,features[i].color.toBytes().slice(0,3)]));
        const {house}=await extractBuilding(source,buffer,entry.overrideAbort.signal,{style,roofs,appearance:record.appearance});
        if(disposed||entry.dead)continue;
        const shader=shaderFactory({house,appearance:record.appearance});owned={shader,entry,ready:false,gpuPending:new Set(),canDraw:entry.canDraw};entry.customModels.push(owned);
        owned.onGpuReady=()=>{if(entry.dead||disposed)return;owned.ready=true;for(const feature of features)feature.color=new C.Color(1,1,1,0);};
        const model=await loadHouseModel(C,viewer,house,{customShader:shader,id:{houseSource:source}});owned.model=model;
        if(disposed||entry.dead){viewer.scene.primitives.remove(model);continue;}
        // Keep the original visible until the replacement is actually ready to render.
        owned.detach=warmup.attach(model,owned);
      }catch(e){if(owned){owned.error=true;if(!owned.shader.isDestroyed())owned.shader.destroy();}if(!disposed&&!entry.dead)console.warn('Custom house retained its fallback:',e.message);}
    }
  }
  return {
    attach,
    drop(entry){entry.overrideAbort?.abort();for(const owned of entry.customModels||[]){owned.detach?.();if(owned.model&&!owned.model.isDestroyed())viewer.scene.primitives.remove(owned.model);if(!owned.shader.isDestroyed())owned.shader.destroy();}entry.customModels=[];},
    dispose(){disposed=true;abort.abort();},
  };
}
