// swissBUILDINGS3D can encode a building's roof and walls as separate features.
// Their UUID is the same, sometimes written with braces or an ID_ prefix.
export function buildingUuid(value) {
  if(typeof value!=='string')return;
  const id=value.trim().replace(/^ID_/i,'').replace(/^\{([^{}]+)\}$/,'$1').toLowerCase();
  return /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/.test(id)?id:undefined;
}
export function resolveHouseMembers(identities,part,feature) {
  const id=buildingUuid(identities[part]?.[feature]);
  if(!id)return {part,feature};
  const members=[];
  identities.forEach((values,p)=>values.forEach((value,f)=>{if(buildingUuid(value)===id)members.push({part:p,feature:f});}));
  if(members.length>64)throw Error('Building has too many source components.');
  return {...members[0],buildingId:id,members};
}
export const sourceMembers=s=>s.members||[{part:s.part,feature:s.feature}];
export const sameHouseTile=(a,b)=>a.tile.url===b.tile.url&&JSON.stringify(a.tile.frame)===JSON.stringify(b.tile.frame);
export const housesOverlap=(a,b)=>sameHouseTile(a,b)&&sourceMembers(a).some(x=>sourceMembers(b).some(y=>x.part===y.part&&x.feature===y.feature));
export const sourceKey=s=>JSON.stringify(s.members?.length>1?
  [s.tile.url,s.tile.frame,'building',s.buildingId]:[s.tile.url,s.tile.frame,s.part,s.feature]);
