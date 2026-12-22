import {SIZE,sub,dot,triangleSignature,faceBoundaryEdges,resizeHouse,bindAtlasTriangles} from './house-geometry.js';

// Only source triangle identifiers and planar UV frames are persisted, not vertices.
function triangleId(triangle,origin) {
  let a=2166136261,b=3339675911;
  for(const c of triangleSignature(triangle,origin)){a=Math.imul(a^c.charCodeAt(0),16777619);b=Math.imul(b^c.charCodeAt(0),2246822519);}
  return (a>>>0).toString(16).padStart(8,'0')+(b>>>0).toString(16).padStart(8,'0');
}
export function compactHouse(house) {
  if(house.compact)return resizeHouse(house);
  if(house.layout)return house.layout;
  house=resizeHouse(house);
  const faces=house.faces.map(f=>{
    const [p,q,r]=house.mesh[f.members[0]].points,[s,t,w]=f.points[0],ab=sub(q,p),ac=sub(r,p),bb=dot(ab,ab),cc=dot(ac,ac),bc=dot(ab,ac),det=bb*cc-bc*bc;
    const projection=[0,1].flatMap(k=>{const db=t[k]-s[k],dc=w[k]-s[k],gradient=ab.map((v,i)=>(v*(db*cc-dc*bc)+ac[i]*(dc*bb-db*bc))/det);return [...gradient,s[k]-dot(gradient,p)];});
    return {id:f.id,members:f.members,projection,width:f.width,height:f.height,rect:f.rect,...(f.atlasTransform?{atlasTransform:f.atlasTransform}:{}),color:f.color};
  });
  return {compact:1,version:house.version,size:house.size,gutter:house.gutter??3,origin:house.origin,triangles:house.mesh.map(t=>triangleId(t,house.origin)),faces,
    ...(house.uvs?{uvs:house.uvs,uvIndices:house.uvIndices,uvCharts:house.uvCharts}:{}),
    ...(house.optimization?{optimization:{algorithm:house.optimization.algorithm,coverage:house.optimization.coverage}}:{})};
}
export function expandHouse(layout,triangles) {
  if(layout.mesh)return resizeHouse(layout);
  const lookup=new Map();
  for(const t of triangles){const id=triangleId(t);if(lookup.has(id)&&triangleSignature(t)!==triangleSignature(lookup.get(id)))throw Error('Ambiguous source triangle.');lookup.set(id,t);}
  const mesh=layout.triangles.map(id=>{const t=lookup.get(id);if(!t)throw Error('The pinned swisstopo geometry no longer matches this texture.');return {...t,points:t.points.map(p=>sub(p,layout.origin))};});
  const house={version:layout.version,size:layout.size,gutter:layout.gutter,origin:layout.origin,mesh,faces:layout.faces.map(({projection,...f})=>({...f,
    points:f.members.map(i=>mesh[i].points.map(p=>[dot(projection.slice(0,3),p)+projection[3],dot(projection.slice(4,7),p)+projection[7]])),boundary:[]})),...(layout.optimization?{optimization:layout.optimization}:{}),
    ...(layout.uvs?{uvs:layout.uvs,uvIndices:layout.uvIndices,uvCharts:layout.uvCharts}:{})};
  bindAtlasTriangles(house);
  for(const f of house.faces)f.boundary=faceBoundaryEdges(house,f);
  Object.defineProperty(house,'layout',{value:layout});return house;
}
