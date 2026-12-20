import {readFile,writeFile,stat} from 'node:fs/promises';
import {createHash} from 'node:crypto';

// Keep complete ways, including the portions that continue beyond the query box.
const endpoint='https://overpass.osm.ch/api/interpreter';
const query='[out:json][timeout:60];(way["highway"~"^(motorway|trunk|primary|secondary|tertiary)(_link)?$|^(residential|living_street|unclassified|path|footway|track|steps)$"](46.625,7.78,46.735,7.955);way["railway"~"^(rail|narrow_gauge|light_rail|tram|funicular)$"](46.625,7.78,46.735,7.955););out tags geom;';
if(process.argv[2]==='--url'){
  console.log(endpoint+'?data='+encodeURIComponent(query));
  process.exit(0);
}
const input=process.argv[2]||'.local/interlaken-overpass.json';
const bytes=await readFile(input),raw=JSON.parse(bytes);
if(raw.remark||!raw.osm3s?.timestamp_osm_base||!Array.isArray(raw.elements))throw Error('Incomplete Overpass response');
const ids=new Set();
const ways=raw.elements.map(({type,id,tags,geometry})=>{
  if(type!=='way'||!Number.isSafeInteger(id)||ids.has(id)||!(tags?.highway||tags?.railway)||!Array.isArray(geometry)||geometry.length<2)
    throw Error(`Invalid or duplicate way ${id}`);
  ids.add(id);
  const coordinates=[];
  let intersects=false;
  for(const {lon,lat} of geometry){
    if(!Number.isFinite(lon)||!Number.isFinite(lat)||lon<7||lon>9||lat<46||lat>47)throw Error(`Bad coordinates on way ${id}`);
    if(lon>=7.78&&lon<=7.955&&lat>=46.625&&lat<=46.735)intersects=true;
    coordinates.push(lon,lat);
  }
  if(!intersects)throw Error(`Way ${id} outside Interlaken`);
  return {id,tags,coordinates};
});
if(ways.length<3000||!ways.some(w=>w.tags.highway==='motorway')||!ways.some(w=>w.tags.railway==='rail')||!ways.some(w=>w.tags.sac_scale))
  throw Error('Unexpected Interlaken coverage');
const source={endpoint,query,sourceBaseVersion:raw.osm3s.timestamp_osm_base,retrievedAt:(await stat(input)).mtime.toISOString(),
  sha256:createHash('sha256').update(bytes).digest('hex'),attribution:'© OpenStreetMap contributors',
  attributionUrl:'https://www.openstreetmap.org/copyright',license:'ODbL-1.0',licenseUrl:'https://opendatacommons.org/licenses/odbl/1-0/'};
const header=JSON.stringify({format:'flytastic-ways-v1',source});
await writeFile(new URL('../public/overlays/interlaken.json',import.meta.url),
  header.slice(0,-1)+',"ways":[\n'+ways.sort((a,b)=>a.id-b.id).map(w=>JSON.stringify(w)).join(',\n')+'\n]}\n');
console.log(`Prepared ${ways.length} OpenStreetMap ways around Interlaken.`);
