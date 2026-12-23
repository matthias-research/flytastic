import {sameHouseTile,sourceMembers} from './house-source.js';
import {facadeStyle} from './building-appearance.js';
import {appearanceKey,validateAppearance} from './house-appearance.js';

function featureStyle(entry,source,features){
  const first=features[0],{part,feature}=source;
  const style=facadeStyle(first.getProperty('UUID')||first.getProperty('gml:id'),first.getProperty('EGID')||`${entry.tile.url}:${part}:${feature}`);
  const roofs=Object.fromEntries(sourceMembers(source).map((m,i)=>[m.part+':'+m.feature,features[i].color.toBytes().slice(0,3)]));
  return {style,roofs};
}

export function houseSelection(entry,members){
  const features=sourceMembers(members).map(m=>entry.parts[m.part].getFeature(m.feature));
  return {tile:entry.tile,...members,...featureStyle(entry,members,features)};
}

// One compact download per viewer. Each long-lived scenery worker receives
// its own lookup once, then only individual changes made by this viewer.
export function createHouseBatch(){
  const records=new Map(),installed=new WeakSet();
  let loaded=false;
  const ready=fetch('/api/house-appearance/batch',{signal:AbortSignal.timeout(8000)})
    .then(async response=>{
      if(!response.ok)throw Error('House settings unavailable');
      for(const [key,appearance] of await response.json()){
        if(records.has(key))continue;
        try{records.set(key,validateAppearance(appearance));}catch{console.warn('Ignoring invalid house parameters');}
      }
    }).catch(error=>console.warn('Using automatic house settings:',error.message))
    .finally(()=>{loaded=true;});
  return {
    ready,
    install(worker){
      if(!loaded)return false;
      if(!installed.has(worker)){
        worker.postMessage({type:'appearances',records});
        installed.add(worker);
      }
      return true;
    },
    update(record){
      const key=appearanceKey(record.source);
      if(JSON.stringify(records.get(key))===JSON.stringify(record.appearance))return false;
      records.set(key,record.appearance);
      return true;
    },
  };
}

// A paste can change spacing. Recompute the affected tile's grid on its
// existing worker and swap the lookup without replacing any Cesium models.
export function refreshHouse(worker,entries,record){
  if(!worker)return;
  worker.postMessage({type:'appearance',key:appearanceKey(record.source),appearance:record.appearance});
  for(const entry of entries){
    if(entry.tile.kind!=='houses'||!sameHouseTile(entry,record.source))continue;
    if(!entry.id)continue;
    entry.refresh=(entry.refresh??0)+1;
    worker.postMessage({type:'facades',id:entry.id,refresh:entry.refresh,tile:{...entry.tile,bounds:undefined},blob:entry.blob});
  }
}

export function applyFacades(entry,data){
  if(data.error){console.warn('House refresh failed:',data.error);return;}
  if((entry.appliedRefresh??0)>(data.refresh??0)||data.refresh&&data.refresh!==entry.refresh)return;
  entry.facades=data.facades;
  entry.customHouses=data.customHouses??0;
  entry.appliedRefresh=data.refresh??0;
}
