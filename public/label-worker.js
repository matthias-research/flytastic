import {labelAltitude} from './label-terrain.js';

const meshes=new Map();
self.onmessage=({data})=>{
  if(data.mesh){meshes.set(data.id,data.mesh);return;}
  const keep=new Set(data.ids);
  for(const id of meshes.keys())if(!keep.has(id))meshes.delete(id);
  const tiles=data.ids.map(id=>meshes.get(id));
  self.postMessage(data.labels.map(label=>labelAltitude(tiles,data.eye,label)));
};
