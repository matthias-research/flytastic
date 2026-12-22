// Distances are metres above/beside local ground, independent of sea level.
export const DETAIL = Object.freeze({enter:450,exit:650,radius:800,fadeStart:500,fadeEnd:750,maxTiles:24,maxBytes:2*1024*1024,maxFeatures:8192});
export function flightDetailRadius(value){return Number.isFinite(+value)&&value!==null?Math.max(200,Math.min(5000,Math.round(+value/100)*100)):DETAIL.radius;}
export function treeDetailRadius(value){
  return Number.isFinite(+value)?Math.max(100,Math.min(1000,Math.round(+value/10)*10)):100;
}
export const TILE_DETAIL = Object.freeze({level:16,groupLevel:15,maxGroups:2,maxSources:128});
export function regionsOverlap(a,b) {return a[0]<=b[2]&&a[2]>=b[0]&&a[1]<=b[3]&&a[3]>=b[1];}

// Saved settings for buildings without UUIDs use the source tile and feature ID.
// Keep the original publication and supplement only gaps in its coverage.
const buildings='https://3d.geo.admin.ch/ch.swisstopo.swissbuildings3d.3d/v1/';
export const buildingTileset=buildings+'20260520/tileset.json';

// Gossau ZH, north to south. Each # is a published November leaf whose
// footprint is disjoint from every May leaf. See scripts/check-building-coverage.mjs.
const gossauRows=[
  '....#...................................',
  '........######.#........................',
  '.........####.............#..#######.##.',
  '.........####.....#........#..########..',
  '.....#....##...##........#....#######...',
  '.....##..##...##....#.........#######...',
  '......#.....#............###.##########.',
  '.......#.............#...####.##########',
  '.......##.................######.######.',
  '........#.##..#...........####.######...',
  '#........##.#.#.#....#..######..#####...',
  '.....##.#..####.....#...#######..#####..',
  '...##.###...###.........#######..#####..',
  '....#.#..##.####..####..########.#.###..',
  '....###############.....###########.....',
  '....#.############......###..####.#.....',
  '.....##############....###...#####......',
  '.....###############.....#......##......',
  '....####.############....###...#.##.....',
  '...#####.############..#..##..##........',
  '....#.#.....########..........##........',
  '......#..#.########...........##..#.....',
  '.............######.##.......#..##......',
  '.....###.....#.#.##.#..#.##...#.##.##...',
  '...............##.##..#...#........##...',
  '...........##...#..##....###.#......#.#.',
  '................##...#....#####.......#.',
  '................#...........####........',
  '.............................#.#........',
];
export function supplementalBuildings(){
  // Level 11 grid from the 20261116 sb3_0 manifest, in radians. The
  // conservative vertical bounds contain all the selected leaves.
  const west=.1124855278350822,south=.7996693598163742;
  const dx=(.1688218613180878-west)/2048,dy=(.8342953819889662-south)/2048;
  const bounds=(x,y,w,h)=>({region:[west+x*dx,south+y*dy,west+(x+w)*dx,south+(y+h)*dy,430,600]});
  const x0=1456,y0=1552,width=gossauRows[0].length,height=gossauRows.length;
  const children=gossauRows.map((row,i)=>{
    const y=y0-i,leaves=[];
    for(let j=0;j<row.length;j++)if(row[j]==='#'){
      const x=x0+j;
      leaves.push({boundingVolume:bounds(x,y,1,1),geometricError:0,
        content:{uri:buildings+`20261116/sb3_0/11/${x}/${y}.b3dm`}});
    }
    return {boundingVolume:bounds(x0,y,width,1),geometricError:200,children:leaves};
  });
  return {boundingVolume:bounds(x0,y0-height+1,width,height),geometricError:1000,refine:'ADD',children};
}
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
