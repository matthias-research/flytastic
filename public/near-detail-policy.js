// Distances are metres above/beside local ground, independent of sea level.
export const DETAIL = Object.freeze({enter:450,exit:650,radius:800,fadeStart:500,fadeEnd:750,maxTiles:24,maxBytes:2*1024*1024,maxFeatures:8192});
export function flightDetailRadius(value){return Number.isFinite(+value)&&value!==null?Math.max(200,Math.min(5000,Math.round(+value/100)*100)):DETAIL.radius;}
export function treeDetailRadius(value){
  return Number.isFinite(+value)?Math.max(100,Math.min(1000,Math.round(+value/10)*10)):100;
}
export const TILE_DETAIL = Object.freeze({level:16,groupLevel:15,maxGroups:2,maxSources:128});
export function regionsOverlap(a,b) {return a[0]<=b[2]&&a[2]>=b[0]&&a[1]<=b[3]&&a[3]>=b[1];}
export function completeTileCoverage(found,regions) {
  const groups=regions.map(r=>{
    const tiles=found.filter(t=>regionsOverlap(r.bounds,t.boundingVolume.region));
    return {id:r.id,urls:[...new Set(tiles.map(t=>t.url))],error:tiles.length>TILE_DETAIL.maxSources?'Scenery exceeds the complete-tile budget':''};
  });
  const chosen=new Map(),byUrl=new Map(found.map(t=>[t.url,t]));
  for(const group of groups)if(!group.error)for(const url of group.urls)if(!chosen.has(url))chosen.set(url,byUrl.get(url));
  if(chosen.size>TILE_DETAIL.maxSources)throw Error('Complete terrain tiles exceed the scenery budget');
  return {tiles:[...chosen.values()],groups};
}
export function detailNear(clearance,active) {
  return Number.isFinite(clearance)&&clearance<(active?DETAIL.exit:DETAIL.enter);
}
export function regionDistance(region,longitude,latitude) {
  if(!region)return Infinity;
  const dx=(longitude-Math.max(region[0],Math.min(region[2],longitude)))*6378137*Math.cos(latitude);
  const dy=(latitude-Math.max(region[1],Math.min(region[3],latitude)))*6378137;
  return Math.hypot(dx,dy);
}
export function regionInView(region,planes) {
  if(!planes)return true;
  function ecef(lon,lat,height) {
    const s=Math.sin(lat),n=6378137/Math.sqrt(1-.0066943799901413165*s*s);
    return [(n+height)*Math.cos(lat)*Math.cos(lon),(n+height)*Math.cos(lat)*Math.sin(lon),(n*(1-.0066943799901413165)+height)*s];
  }
  const center=ecef((region[0]+region[2])/2,(region[1]+region[3])/2,(region[4]+region[5])/2);
  let radius=0;
  for(const lon of [region[0],region[2]])for(const lat of [region[1],region[3]])for(const h of [region[4],region[5]]) {
    const p=ecef(lon,lat,h);radius=Math.max(radius,Math.hypot(...p.map((v,i)=>v-center[i])));
  }
  return planes.every(p=>p[0]*center[0]+p[1]*center[1]+p[2]*center[2]+p[3]>=-radius);
}
export const identity=()=>[1,0,0,0,0,1,0,0,0,0,1,0,0,0,0,1];
export function multiply(a,b) {
  const c=new Array(16).fill(0);
  for(let col=0;col<4;col++)for(let row=0;row<4;row++)for(let k=0;k<4;k++)c[col*4+row]+=a[k*4+row]*b[col*4+k];
  return c;
}
export function transform(m,p) {return [0,1,2].map(i=>m[i]*p[0]+m[4+i]*p[1]+m[8+i]*p[2]+m[12+i]);}
export function geographic([x,y,z]) {
  const r=Math.hypot(x,y),e2=.0066943799901413165;let lat=Math.atan2(z,r*(1-e2));
  for(let i=0;i<6;i++){const n=6378137/Math.sqrt(1-e2*Math.sin(lat)**2);lat=Math.atan2(z+e2*n*Math.sin(lat),r);}
  return [Math.atan2(y,x)*180/Math.PI,lat*180/Math.PI];
}
