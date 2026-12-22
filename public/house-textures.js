import {loadHouseModel} from './house-geometry.js';
import {housesOverlap,sourceMembers,buildingUuid,resolveHouseMembers} from './house-source.js';
import {extractBuilding} from './house-building.js';
import {facadeStyle} from './building-appearance.js';

// One manifest fetch per detail session; full geometry/images only for resident tiles.
export function createHouseTextures(C,viewer,shaderFactory,warmup,excludeHouse) {
  let disposed=false;
  const abort=new AbortController();
  const manifest=fetch('/api/house-textures',{signal:abort.signal}).then(r=>{if(!r.ok)throw Error('Texture index unavailable');return r.json();})
    .then(items=>items.filter(item=>!items.some(other=>other.id!==item.id&&
      (other.appearance&&!item.appearance&&(other.source.buildingId&&other.source.buildingId===item.source.buildingId||housesOverlap(item.source,other.source))||
      !item.appearance&&sourceMembers(item.source).length===1&&sourceMembers(other.source).length>1&&housesOverlap(item.source,other.source)))))
    .catch(()=>[]);
  async function attach(entry) {
    entry.customStarted=true;
    const records=await manifest;if(disposed||entry.dead||!records.length)return;
    const identities=entry.parts.map(part=>Array.from({length:part.featuresLength},(_,i)=>{const f=part.getFeature(i);return f.getProperty('UUID')||f.getProperty('gml:id');}));
    const items=records.filter(r=>(r.source.tile.url===entry.tile.url&&JSON.stringify(r.source.tile.frame)===JSON.stringify(entry.tile.frame)||
      r.appearance&&r.source.buildingId&&identities.some(part=>part.some(value=>buildingUuid(value)===r.source.buildingId)))&&
      !(excludeHouse&&(housesOverlap(r.source,excludeHouse)||r.source.buildingId&&r.source.buildingId===excludeHouse.buildingId)));
    for(const item of items) {
      if(disposed||entry.dead)return;
      let owned;
      try {
        const url=`/api/house-textures/${item.id}?slot=draft`;
        entry.textureAbort||=new AbortController();
        const response=await fetch(url,{signal:AbortSignal.any([abort.signal,entry.textureAbort.signal])});
        if(!response.ok)throw Error('Texture record unavailable');
        const record=await response.json();if(!record||disposed||entry.dead)continue;
        let source=record.source;
        if(record.appearance!==undefined&&source.buildingId) {
          const part=identities.findIndex(values=>values.some(value=>buildingUuid(value)===source.buildingId));
          if(part<0)continue;
          const feature=identities[part].findIndex(value=>buildingUuid(value)===source.buildingId);
          source={tile:entry.tile,...resolveHouseMembers(identities,part,feature)};
        }
        const buffer=await (await fetch(entry.blob,{signal:entry.textureAbort.signal})).arrayBuffer();
        const atlas=record.atlas?new URL(record.atlas,location.href).href:undefined;
        const members=sourceMembers(source);
        const features=members.map(m=>{const part=entry.parts[m.part];return part&&m.feature<part.featuresLength?part.getFeature(m.feature):undefined;});
        if(features.some(f=>!f))continue;
        const first=features[0],{part,feature}=source;
        const style=facadeStyle(first.getProperty('UUID')||first.getProperty('gml:id'),first.getProperty('EGID')||`${entry.tile.url}:${part}:${feature}`);
        const roofs=Object.fromEntries(members.map((m,i)=>[m.part+':'+m.feature,features[i].color.toBytes().slice(0,3)]));
        const {house}=await extractBuilding(source,buffer,entry.textureAbort.signal,{house:record.house,colors:record.colors,atlas,style,roofs,appearance:record.appearance});
        if(disposed||entry.dead)continue;
        record.house=house;
        const shader=shaderFactory(record);owned={shader,entry,ready:false,gpuPending:new Set(),canDraw:entry.canDraw};entry.customModels.push(owned);
        owned.onGpuReady=()=>{if(entry.dead||disposed)return;owned.ready=true;for(const feature of features)feature.color=new C.Color(1,1,1,0);};
        const model=await loadHouseModel(C,viewer,record.house,record.atlas,{customShader:shader,colors:record.colors,id:{houseSource:source}});owned.model=model;
        if(disposed||entry.dead){viewer.scene.primitives.remove(model);continue;}
        // Keep the original visible until the replacement is actually ready to render.
        owned.detach=warmup.attach(model,owned);
      }catch(e){if(owned){owned.error=true;if(!owned.shader.isDestroyed())owned.shader.destroy();}if(!disposed&&!entry.dead)console.warn('Custom house retained its fallback:',e.message);}
    }
  }
  return {
    attach,
    drop(entry){entry.textureAbort?.abort();for(const owned of entry.customModels||[]){owned.detach?.();if(owned.model&&!owned.model.isDestroyed())viewer.scene.primitives.remove(owned.model);if(!owned.shader.isDestroyed())owned.shader.destroy();}entry.customModels=[];},
    dispose(){disposed=true;abort.abort();},
  };
}
